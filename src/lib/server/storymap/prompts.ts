import type { ChatMessage } from '../llm/client';

/** The app's fixed instruction for reading one chapter for the story map. Not editable. */
export const MAP_INSTRUCTION =
  'Read the chapter below and describe it for a map of the story. Reply with one JSON object and nothing else: {"tension": a whole number from 1 to 10, "mood": one of "calm", "warm", "uneasy", "tense", "dark", "bright", "place": where most of the chapter happens, in at most five words, "event": the one thing that happens in this chapter that the story could not do without, as one sentence of at most 30 words in the past tense, "people": everyone who appears in the chapter and acts or speaks, however briefly, by the name or title the chapter gives them, at most 8, the most important first; leave out crowds and groups ("the sailors", "two men")}. Use the whole tension scale: 1 to 3 for a quiet chapter (rest, talk, travel without danger), 4 to 6 when something is at stake but nothing breaks, 7 or 8 for open conflict or danger, 9 or 10 only for a chapter that could be the height of a whole story. Most chapters of a story fall between 3 and 7. When the chapter means someone from the lists of names you are given, use that exact name. Include nothing that is not in the chapter.';

/** The app's fixed instruction for naming the themes of a story's map. Not editable. */
export const THEMES_INSTRUCTION =
  'Below is a list of a story\'s chapters, each with what happened in it. Group neighbouring chapters that belong to one stretch of the story (one goal, one journey, one trial after another) and give each stretch a name of at most five words, as a part title in a novel would read. Reply with one JSON object and nothing else: {"themes": [{"name": "...", "from": first chapter number, "to": last chapter number}]}. Stretches run in story order, do not overlap and have at least two chapters. Leave out a chapter that belongs to no stretch.';

/** The app's fixed instruction for judging the people of a story's Circle. Not editable. */
export const PEOPLE_INSTRUCTION =
  'Below are a story\'s chapters, each with what happened in it, then the story\'s central character, then the other people of the story with the chapters they appear in. For each of those people, say what they are to the central character by the end of the chapters given. Reply with one JSON object and nothing else: {"people": [{"name": the name exactly as listed, "bond": a whole number from 1 (crossed the central character\'s path and left no mark) to 5 (one of the few who shape the central character\'s story), "side": one of "with" (on the central character\'s side), "against" (opposed to them), "both" (it changed, or it is mixed), "neither", "words": what they are to the central character, in at most eight words, lower case, no full stop}]}. Bond is how much the person matters to the central character, as a friend or as an enemy. Use only what the chapters say; when they say too little about someone, give bond 1 or 2 and side "neither". List every person once.';

/** Everything a chapter's map request is built from. */
export type MapInput = {
  /** The story's effective editor prompt. */
  editorPrompt: string;
  /** The cast's names, so the editor spells them as the story does. */
  castNames: string[];
  /** Names found in earlier chapters, so one person keeps one spelling. */
  knownNames: string[];
  /** The chapter's number in the story. */
  number: number;
  title: string;
  body: string;
};

/** One chapter as a themes request lists it. */
export type ThemesChapter = { number: number; title: string; place: string; event: string };

/** Everything a themes request is built from. */
export type ThemesInput = {
  /** The story's effective editor prompt. */
  editorPrompt: string;
  /** The chapters that have facts, in story order. */
  chapters: ThemesChapter[];
};

/**
 * The heading line for a chapter in a model message, as the summary builder writes it.
 * @param number the chapter's number in the story
 * @param title the chapter's title
 */
function headingOf(number: number, title: string): string {
  const trimmed = title.trim();
  return trimmed === '' || /^chapter\s+\d+$/i.test(trimmed) ? `# Chapter ${number}` : `# Chapter ${number}: ${trimmed}`;
}

/**
 * The system and user messages of a chapter's map request: the editor prompt and the fixed instruction, then the cast
 * names, the names seen in earlier chapters and the one chapter. Pure.
 * @param input the editor prompt, the names and the chapter
 */
export function buildMapMessages(input: MapInput): ChatMessage[] {
  const system = [input.editorPrompt.trim(), MAP_INSTRUCTION].filter((part) => part !== '').join('\n\n');
  const cast = input.castNames.map((name) => name.trim()).filter((name) => name !== '');
  const seen = new Set(cast.map((name) => name.toLowerCase()));
  const known: string[] = [];
  for (const raw of input.knownNames) {
    const name = raw.trim();
    if (name === '') continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    known.push(name);
    if (known.length === 40) break;
  }
  const user = [
    ...(cast.length > 0 ? [`The people of this story: ${cast.join(', ')}.`] : []),
    ...(known.length > 0 ? [`Names used in earlier chapters: ${known.join(', ')}.`] : []),
    headingOf(input.number, input.title) + '\n' + input.body,
  ];
  return [
    { role: 'system', content: system },
    { role: 'user', content: user.join('\n\n') },
  ];
}

/**
 * The system and user messages of a themes request: the editor prompt and the fixed instruction, then one line per
 * chapter that has facts. Pure.
 * @param input the editor prompt and the chapters
 */
export function buildThemesMessages(input: ThemesInput): ChatMessage[] {
  const system = [input.editorPrompt.trim(), THEMES_INSTRUCTION].filter((part) => part !== '').join('\n\n');
  const lines = input.chapters.map((c) => `Chapter ${c.number}: ${c.title.trim()} (${c.place.trim()}). ${c.event.trim()}`);
  return [
    { role: 'system', content: system },
    { role: 'user', content: lines.join('\n') },
  ];
}

/** One chapter as a Circle request tells it: its summary when it has one, else its key event. */
export type PeopleChapter = { number: number; title: string; told: string };

/** Everything a Circle request is built from. */
export type PeopleInput = {
  /** The story's effective editor prompt. */
  editorPrompt: string;
  /** The central character's name. */
  center: string;
  /** The other people, each with the numbers of the chapters they appear in. */
  people: { name: string; chapters: number[] }[];
  /** The chapters that have facts, in story order. */
  chapters: PeopleChapter[];
};

/**
 * The system and user messages of a Circle request: the editor prompt and the fixed instruction, then the chapters as
 * told, the central character and the people with their chapters. Pure.
 * @param input the editor prompt, the centre, the people and the chapters
 */
export function buildPeopleMessages(input: PeopleInput): ChatMessage[] {
  const system = [input.editorPrompt.trim(), PEOPLE_INSTRUCTION].filter((part) => part !== '').join('\n\n');
  const told = input.chapters.map((c) => headingOf(c.number, c.title) + '\n' + c.told.trim());
  const people = input.people.map((p) => `- ${p.name} (${p.chapters.length === 1 ? 'chapter' : 'chapters'} ${p.chapters.join(', ')})`);
  const user = [...told, `The central character: ${input.center}.`, 'The other people:\n' + people.join('\n')];
  return [
    { role: 'system', content: system },
    { role: 'user', content: user.join('\n\n') },
  ];
}

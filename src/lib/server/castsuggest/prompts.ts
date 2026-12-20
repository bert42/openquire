import { castBlock, charName, fillCastText, type CastInput } from '../cast/block';
import type { ChatMessage } from '../llm/client';
import { fillNames } from '../workbench/context';

/** Told to the editor when chapters after the one it reads from exist. */
export const CAST_LATER_CHAPTERS = 'Later chapters exist, and the cast may already hold newer facts from them. Do not replace a newer fact with an older one from this chapter.';

/** The app's fixed cast task: where each change goes, what to propose and the reply format. Not editable, so settings cannot break the contract. */
export const CAST_INSTRUCTION = [
  'Propose changes to the people in the cast so their sheets keep up with what the story has shown. Each person has four texts you may change: Personality (the unlabelled paragraph under the name), Looks, Voice and In this story. Never propose a change to a name or to the traits.',
  'Where a change goes:',
  '- personality, looks, voice: the person herself, in every story she is in. Use them for a lasting change to body and looks (injuries, scars, a changed appearance), skills and experience gained, a lasting change of outlook or temperament, and a lasting change in how she speaks. Never put plot state there.',
  '- story ("In this story"): this story only. Use it for what she knows and believes here, where she is and what she carries, how she stands with the other people of this story, and what she wants in this plot.',
  'Do not repeat what the story notes already say (they are given to you only for reference). Do not propose passing moods or events as a log: a sheet holds who someone is now, not what happened to her.',
  'Keep changes small and targeted. Do not reword what is still right; leave it alone. Match the style of the existing text.',
  'Each change is one of:',
  '- add: new text appended to the end of that field.',
  '- replace: an existing passage, quoted exactly, with new text.',
  '- remove: an existing passage, quoted exactly.',
  'Quote existing text exactly as shown in the cast, character for character, and only the text of the field itself: never the label ("Looks:", "Voice:", "In this story:") in front of it. Quote the shortest passage that is unambiguous.',
  'Second task, as important as the first: list under "people" every person of these chapters who is not in the cast. A main character who is missing from the cast must be listed.',
  '- A person counts when they have a name and act or speak in the chapters. Leave out passers-by, people who are only mentioned, people without a name, and everyone who is already in the cast.',
  '- name: the fullest name the chapters give the person.',
  '- personality, looks, voice: a few sentences each, written like a character sheet (who the person is, not what happened), only from what the chapters show. Leave a field as "" when the chapters show nothing for it; never invent.',
  '- story: where the person stands in this story now: what they know and want here, and how they stand with the others.',
  '- reason: one sentence on their part in the chapters. chapter: the chapter they first appear in.',
  "- A person whose name is in the list of the author's library must be listed too. Their sheet exists already, so give the name exactly as the list has it, leave personality, looks and voice as \"\", and fill story, reason and chapter.",
  'Reply with exactly one JSON object and nothing outside it, in this form:',
  '{"suggestions":[{"character":"<name as in the cast>","field":"personality|looks|voice|story","op":"add|replace|remove","old":"<the existing passage, for replace and remove>","new":"<the new text, for add and replace>","reason":"<one sentence>","chapter":<number of the chapter that shows it>}],"people":[{"name":"<name>","personality":"","looks":"","voice":"","story":"","reason":"<one sentence>","chapter":<number of the chapter they first appear in>}]}',
  'When the cast needs no change and nobody is missing from it, reply {"suggestions":[],"people":[]}.',
].join('\n');

/** Told to the editor in a later part of a run that reads the story in parts, above the changes the earlier parts proposed. */
export const CAST_EARLIER_PROPOSED =
  'These changes were already proposed from the earlier chapters, which you are not shown now. Do not propose them again. The cast above does not show them yet, so quote only text that is in the cast as shown. If these chapters overtake one of them, propose the newer change and say so in the reason.';

/** Told to the editor in a later part of a run that reads the story in parts, above the names of the people the earlier parts proposed. */
export const CAST_EARLIER_PEOPLE = 'These people were already proposed from the earlier chapters. Do not list them again:';

/** Told to the editor, in place of the cast, when the story has no cast yet. */
export const CAST_EMPTY = 'This story has no cast yet, so there is no sheet to change: reply with an empty "suggestions" list. Every person with a name who acts or speaks in the chapters is missing from the cast and belongs under "people".';

/** Heads the names of the author's library characters who are not in this story's cast. */
export const CAST_LIBRARY_HEADING = "# Characters in the author's library who are not in this cast (names only)";

/** A change an earlier part of the same run proposed, as the later parts are told it. */
export type EarlierProposal = { character: string; field: string; op: string; old: string; new: string };

/** Everything a cast request is built from. */
export type CastSuggestInput = {
  editorPrompt: string;
  cast: CastInput;
  /** What {{user}} stands for. */
  userName: string;
  /** The story notes, sent for reference only. */
  notes: string;
  mode: 'chapter' | 'distill';
  /** chapter: the one chapter; distill: every chapter, in position order. */
  chapters: { number: number; body: string }[];
  /** Whether a chapter after the one under review exists. */
  laterExist: boolean;
  /** distill only: true when the chapters given are not the whole story (a run that reads the story in parts). */
  partial?: boolean;
  /** distill only: what the earlier parts of the run proposed; they are not proposed again. */
  earlier?: EarlierProposal[];
  /** Names of the author's library characters who are not in this cast; someone in the chapters under one of them is proposed by that name. */
  library?: string[];
  /** distill only: names of the people the earlier parts of the run proposed; they are not listed again. */
  earlierPeople?: string[];
};

/**
 * Builds the exact messages of a cast run: one system message (the editor prompt and the cast, each member's sheet and
 * "In this story") and one user message (the story notes, read-only; the chapter or the story so far, or "Chapters A
 * to B" for one part of a story read in parts; what the earlier parts proposed, changes and people; the names of the
 * author's library characters outside the cast; the later-chapters sentence when it applies; the fixed instruction).
 * Blank parts are left out (an empty cast has no cast block, and the user message says so with CAST_EMPTY); names are filled as in a check. Pure.
 * @param input the story state and what to read from
 * @returns the system message and the user message
 */
export function buildCastMessages(input: CastSuggestInput): ChatMessage[] {
  const fill = (t: string) => fillNames(t, charName(input.cast), input.userName).trim();

  const system: string[] = [];
  const prompt = fill(input.editorPrompt);
  if (prompt) system.push(prompt);
  const cast = castBlock(fillCastText(input.cast, fill));
  if (cast) system.push(cast);

  const notes = fill(input.notes);
  const user: string[] = [`# Story notes (for reference; do not propose changes to them)\n${notes.trim() === '' ? '(none yet)' : notes}`];
  if (input.mode === 'chapter') {
    const c = input.chapters[0]!;
    user.push(`# Chapter ${c.number}\n${c.body}`);
  } else {
    const heading = input.partial ? `# Chapters ${input.chapters[0]!.number} to ${input.chapters.at(-1)!.number} of the story` : '# The story so far';
    user.push([heading, ...input.chapters.map((c) => `## Chapter ${c.number}\n${c.body}`)].join('\n\n'));
    if (input.earlier && input.earlier.length > 0) {
      user.push(['# Already proposed from the earlier chapters', CAST_EARLIER_PROPOSED, ...input.earlier.map((e) => JSON.stringify(e))].join('\n'));
    }
    if (input.earlierPeople && input.earlierPeople.length > 0) user.push([CAST_EARLIER_PEOPLE, ...input.earlierPeople.map((n) => `- ${n}`)].join('\n'));
  }
  if (input.library && input.library.length > 0) user.push([CAST_LIBRARY_HEADING, ...input.library.map((n) => `- ${n}`)].join('\n'));
  if (input.cast.members.length === 0) user.push(CAST_EMPTY);
  if (input.laterExist) user.push(CAST_LATER_CHAPTERS);
  user.push(CAST_INSTRUCTION);

  return [
    { role: 'system', content: system.join('\n\n') },
    { role: 'user', content: user.join('\n\n') },
  ];
}

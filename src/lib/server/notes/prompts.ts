import { castBlock, charName, fillCastText, type CastInput } from '../cast/block';
import type { ChatMessage } from '../llm/client';
import { fillNames } from '../workbench/context';

/** Told to the editor when chapters after the one it reads from exist. */
export const LATER_CHAPTERS = 'Later chapters exist, and the notes may already hold newer facts from them. Do not replace a newer fact with an older one from this chapter.';

/** The app's fixed notes task: what to propose and the reply format. Not editable, so settings cannot break the contract. */
export const NOTES_INSTRUCTION = [
  'Propose changes to the story notes so they hold what a writer must know to continue the story: who the people are, the state of bodies, objects and places as of the latest chapter, facts established, and the voice.',
  'The notes hold the current state, not a log: when a fact is superseded, replace its line; do not append the history. Keep the notes short, they are sent with every request. Keep their shape: the same headings, one fact per line, in the style of the existing lines. Do not reword lines that are still right.',
  'Each change is one of:',
  "- add: a new line under a section. Give the section's heading as it is written in the notes, or a new heading when none fits.",
  '- replace: an existing line, quoted exactly, with a new line.',
  '- remove: an existing line, quoted exactly.',
  'Reply with exactly one JSON object and nothing outside it, in this form:',
  '{"suggestions":[{"op":"add|replace|remove","section":"<heading>","old":"<the existing line, for replace and remove>","new":"<the new line, for add and replace>","reason":"<one sentence>"}]}',
  'When the notes need no change, reply {"suggestions":[]}.',
].join('\n');

/** Everything a notes request is built from. */
export type NotesInput = {
  editorPrompt: string;
  cast: CastInput;
  /** What {{user}} stands for. */
  userName: string;
  notes: string;
  mode: 'chapter' | 'distill';
  /** chapter: the one chapter; distill: every chapter, in position order. */
  chapters: { number: number; body: string }[];
  /** Whether a chapter after the one under review exists. */
  laterExist: boolean;
};

/**
 * Builds the exact messages of a notes run: one system message (the editor prompt and the cast) and one user
 * message (the notes as they are now, the chapter or the story so far, the later-chapters sentence when it applies, and
 * the fixed instruction). Blank parts are left out; names are filled as in a check. Pure.
 * @param input the story state and what to read from
 * @returns the system message and the user message
 */
export function buildNotesMessages(input: NotesInput): ChatMessage[] {
  const fill = (t: string) => fillNames(t, charName(input.cast), input.userName).trim();

  const system: string[] = [];
  const prompt = fill(input.editorPrompt);
  if (prompt) system.push(prompt);
  const cast = castBlock(fillCastText(input.cast, fill));
  if (cast) system.push(cast);

  const notes = fill(input.notes);
  const user: string[] = [`# Story notes as they are now\n${notes.trim() === '' ? '(none yet)' : notes}`];
  if (input.mode === 'chapter') {
    const c = input.chapters[0]!;
    user.push(`# Chapter ${c.number}\n${c.body}`);
  } else {
    user.push(['# The story so far', ...input.chapters.map((c) => `## Chapter ${c.number}\n${c.body}`)].join('\n\n'));
  }
  if (input.laterExist) user.push(LATER_CHAPTERS);
  user.push(NOTES_INSTRUCTION);

  return [
    { role: 'system', content: system.join('\n\n') },
    { role: 'user', content: user.join('\n\n') },
  ];
}

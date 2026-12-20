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
  'Reply with exactly one JSON object and nothing outside it, in this form:',
  '{"suggestions":[{"character":"<name as in the cast>","field":"personality|looks|voice|story","op":"add|replace|remove","old":"<the existing passage, for replace and remove>","new":"<the new text, for add and replace>","reason":"<one sentence>","chapter":<number of the chapter that shows it>}]}',
  'When the cast needs no change, reply {"suggestions":[]}.',
].join('\n');

/** Told to the editor in a later part of a run that reads the story in parts, above the changes the earlier parts proposed. */
export const CAST_EARLIER_PROPOSED =
  'These changes were already proposed from the earlier chapters, which you are not shown now. Do not propose them again. The cast above does not show them yet, so quote only text that is in the cast as shown. If these chapters overtake one of them, propose the newer change and say so in the reason.';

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
};

/**
 * Builds the exact messages of a cast run: one system message (the editor prompt and the cast, each member's sheet and
 * "In this story") and one user message (the story notes, read-only; the chapter or the story so far, or "Chapters A
 * to B" for one part of a story read in parts; what the earlier parts proposed; the later-chapters sentence when it
 * applies; the fixed instruction). Blank parts are left out; names are filled as in a
 * check. Pure.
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
  }
  if (input.laterExist) user.push(CAST_LATER_CHAPTERS);
  user.push(CAST_INSTRUCTION);

  return [
    { role: 'system', content: system.join('\n\n') },
    { role: 'user', content: user.join('\n\n') },
  ];
}

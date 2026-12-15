import type { ChatMessage } from '../llm/client';
import type { Sheet } from './reply';

/**
 * The app's fixed builder task: draft a whole character sheet from a few sentences and the reply format. Not editable,
 * so settings cannot break the contract.
 */
export const BUILDER_INSTRUCTION = [
  'You are a character builder for a novelist. From what the author writes, draft a character for a work of fiction.',
  'Reply with exactly one JSON object and nothing outside it, with exactly these keys and no others: "name", "tags", "personality", "looks", "voice".',
  'The tags are 3 to 6 short lower-case tags.',
  'The personality runs 80 to 150 words, in the third person, built from concrete habits, history and contradictions instead of adjectives.',
  'The looks run 30 to 60 words and describe the person only: age, build, face, hair and usual clothes. No pose and no background.',
  'The voice runs 30 to 60 words on how they speak, with one or two sample lines in quotes.',
  'Keep every fact the author gave. Give the character an age. Never give a romantic or sexual trait to a character under 18.',
].join('\n');

/** Told with an expansion, after the current sheet and the note. */
const EXPANSION_ENDING = 'Return the whole sheet, keep the name, and change only what the note asks for or what is empty.';

/**
 * Builds the messages of a new-character sheet run: the fixed builder instruction and the author's description.
 * @param description the author's description of the character
 */
export function sheetMessages(description: string): ChatMessage[] {
  return [
    { role: 'system', content: BUILDER_INSTRUCTION },
    { role: 'user', content: `# The character the author described\n\n${description.trim()}` },
  ];
}

/**
 * Builds the messages of an expansion run: the fixed builder instruction and a user message carrying the current
 * sheet, the note and the expansion ending (return the whole sheet, keep the name, change only what the note asks for
 * or what is empty).
 * @param current the character's sheet as it is now
 * @param note what the author wants changed or added; blank asks only for what is empty
 */
export function expandMessages(current: Sheet, note: string): ChatMessage[] {
  const wanted = note.trim() === '' ? '(nothing specific: fill what is empty and deepen what is thin)' : note.trim();
  const user = ['# The current sheet', JSON.stringify(current, null, 2), '# What to change or add', wanted, EXPANSION_ENDING].join('\n\n');
  return [
    { role: 'system', content: BUILDER_INSTRUCTION },
    { role: 'user', content: user },
  ];
}

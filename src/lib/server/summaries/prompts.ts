import type { ChatMessage } from '../llm/client';

/** The app's fixed summary task. Not editable, so settings cannot break what the writer later relies on. */
export const SUMMARY_INSTRUCTION =
  'Summarise the chapter below for the writer who will continue this story and will not see the chapter itself. Write 150 to 250 words of plain prose in the past tense. Say, in order: what happened; who was there; what changed for each person (what they learned, decided, gained, lost or now feel); the facts, places and objects the chapter established; promises made and questions left open. Use the names exactly as the chapter does. Include nothing that is not in the chapter, give no opinion of the writing, and quote no more than a few words. Reply with the summary only: no heading, no list, no preamble.';

/** Everything a summary request is built from. */
export type SummaryInput = {
  /** The story's effective editor prompt. */
  editorPrompt: string;
  /** The cast's names, so the editor spells them as the story does. */
  castNames: string[];
  /** The chapter's number in the story. */
  number: number;
  title: string;
  body: string;
};

/**
 * Builds the exact messages of a summary run: one system message (the editor prompt and the fixed instruction) and one
 * user message (the cast's names and the chapter). Only this one chapter's text is sent. Pure.
 * @param input the editor prompt, the cast's names and the chapter
 * @returns the system message and the user message
 */
export function buildSummaryMessages(input: SummaryInput): ChatMessage[] {
  const system = [input.editorPrompt.trim(), SUMMARY_INSTRUCTION].filter((part) => part !== '').join('\n\n');
  const names = input.castNames.map((name) => name.trim()).filter((name) => name !== '');
  const title = input.title.trim();
  const heading = title === '' || /^chapter\s+\d+$/i.test(title) ? `# Chapter ${input.number}` : `# Chapter ${input.number}: ${title}`;
  const user = [...(names.length > 0 ? [`The people of this story: ${names.join(', ')}.`] : []), heading + '\n' + input.body];
  return [
    { role: 'system', content: system },
    { role: 'user', content: user.join('\n\n') },
  ];
}

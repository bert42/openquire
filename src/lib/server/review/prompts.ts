import { castBlock, charName, fillCastText, type CastInput } from '../cast/block';
import type { ChatMessage } from '../llm/client';
import { fillNames } from '../workbench/context';
import { numbered } from './paragraphs';

/** The editor's system prompt until the author changes it: task-neutral, the task itself is added per run. */
export const DEFAULT_EDITOR_PROMPT =
  "You are the story's editor: a careful reader working with the author. You read closely and remember what the text has already established. You report inconsistencies, not matters of taste, and you never rewrite more than is needed. When you are unsure, or something could be deliberate, you still report it and say so briefly: the author decides.";

/** The app's fixed check task: what to look for and the reply format. Not editable, so settings cannot break the contract. */
export const CHECK_INSTRUCTION = [
  'Check the text above for continuity problems. Look for these kinds:',
  '- physical_state: the state of bodies and objects (wounds, clothes, what is held, open or shut, lit or dark) that does not match what was established.',
  '- count: numbers of people, limbs or things that do not add up.',
  "- voice: a character's voice or the narration's style that does not match the earlier chapters.",
  '- continuity: facts that contradict the earlier chapters or the story notes.',
  '- other: any other real problem of the same weight.',
  '',
  'Reply with exactly one JSON object and nothing outside it, in this form:',
  '{"findings":[{"paragraph":<number>,"quote":"<exact words from that paragraph, as short as identifies the passage>","category":"physical_state|count|voice|continuity|other","confidence":"sure|possible","title":"<a few words>","explanation":"<one or two sentences>","patch":"<replacement for the quote, minimal>" or null}]}',
  'The paragraph is the number in square brackets before it.',
  'confidence is "sure" for a clear contradiction and "possible" when you are in doubt: it is minor, it could be deliberate, or the text could be read either way. Do not leave a doubtful one out: report it as "possible" and say in the explanation what makes you unsure. The author decides what to keep.',
  'Only when you noticed nothing at all, reply {"findings":[]}.',
].join('\n');

/** Told to the editor when the chapter under review is not the latest. */
export const NOTES_ARE_LATEST =
  'The story notes describe the story as of its latest chapter. The chapter you are checking is earlier, so later developments in the notes are not contradictions.';

/** Everything a check request is built from. */
export type CheckInput = {
  editorPrompt: string;
  cast: CastInput;
  notes: string;
  /** What {{user}} stands for. */
  userName: string;
  /** The chapters before the one under review, in order. */
  earlier: { number: number; body: string }[];
  chapterNumber: number;
  /** Whether the chapter under review is the story's latest (a next-chapter draft, or a rework of the last chapter). */
  isLatest: boolean;
  /** The text under review. */
  text: string;
  /** Findings the author kept as is for this text. */
  kept: { quote: string; title: string }[];
};

/**
 * Builds the exact messages of a check: one system message (editor prompt, cast, story notes, and the notes
 * sentence when the chapter is not the latest) and one user message (earlier chapters, the numbered text, the kept
 * findings, the fixed instruction). Blank parts are left out. Pure.
 * @param input the story state and the text under review
 * @returns the system message and the user message
 */
export function buildCheckMessages(input: CheckInput): ChatMessage[] {
  const fill = (t: string) => fillNames(t, charName(input.cast), input.userName).trim();

  const system: string[] = [];
  const prompt = fill(input.editorPrompt);
  if (prompt) system.push(prompt);
  const cast = castBlock(fillCastText(input.cast, fill));
  if (cast) system.push(cast);
  const notes = fill(input.notes);
  if (notes) system.push('## Story notes\n' + notes);
  if (!input.isLatest) system.push(NOTES_ARE_LATEST);

  const user: string[] = [];
  if (input.earlier.length > 0) user.push(['# Earlier chapters', ...input.earlier.map((c) => `## Chapter ${c.number}\n${c.body}`)].join('\n\n'));
  user.push(`# Chapter ${input.chapterNumber}: the text to check\n${numbered(input.text)}`);
  if (input.kept.length > 0) user.push(['# Accepted by the author (do not report)', ...input.kept.map((k) => `- "${k.quote}" (${k.title})`)].join('\n'));
  user.push(CHECK_INSTRUCTION);

  return [
    { role: 'system', content: system.join('\n\n') },
    { role: 'user', content: user.join('\n\n') },
  ];
}

import { castBlock, charName, fillCastText, type CastInput } from '../cast/block';
import type { ChatMessage } from '../llm/client';
import { fillNames } from '../workbench/context';

/** How many words of the newest chapter's end a scene request reads. */
export const CHAPTER_TAIL_WORDS = 1500;

/**
 * Where the co-author looks for a story picture; one is picked at random for each request, so two tries of the same
 * story give different scenes.
 */
export const SCENE_ANGLES: readonly string[] = [
  'a place the story keeps returning to',
  'one object that matters to the story',
  'the weather and the hour of the latest scene',
  'a threshold or a way out',
  'what the place looks like empty',
  'the view from the edge of the world the story lives in',
];

/** The app's fixed scene task. Not editable, so settings cannot break what the picture needs. */
export const SCENE_INSTRUCTION = [
  'Describe, in one paragraph of at most about 120 words, one place or moment of this story as a wide painted scene: the setting, the light, the weather, the objects and the mood.',
  'Show no people, no faces and no text: no people at all, not even in the distance.',
  'Compose it as a panorama whose interest lies in a horizontal band across the middle, since only a strip of it is shown.',
  'Reply with the paragraph only.',
].join(' ');

/** Everything a scene request is built from. */
export type SceneInput = {
  writerPrompt: string;
  cast: CastInput;
  /** What {{user}} stands for. */
  userName: string;
  notes: string;
  premise: string;
  /** The newest chapter outside the trash, or null when there is none. */
  chapter: { number: number; body: string } | null;
  /** The angle picked for this request (one of SCENE_ANGLES). */
  angle: string;
};

/**
 * The last words of a text, with its own spacing kept: the whole text when it has no more than that many words.
 * @param text the text
 * @param words how many words to keep
 */
export function lastWords(text: string, words: number): string {
  const starts = [...text.matchAll(/\S+/g)].map((m) => m.index!);
  if (starts.length <= words) return text.trim();
  return text.slice(starts[starts.length - words]).trim();
}

/**
 * Builds the exact messages of a scene request: one system message (the writer prompt and the cast) and one user
 * message (the story notes, the premise, the end of the newest chapter, the angle, then the fixed instruction). Blank
 * parts are left out; names are filled as in a notes run. Pure.
 * @param input the story state and the angle
 * @returns the system message and the user message
 */
export function buildSceneMessages(input: SceneInput): ChatMessage[] {
  const fill = (t: string) => fillNames(t, charName(input.cast), input.userName).trim();

  const system: string[] = [];
  const prompt = fill(input.writerPrompt);
  if (prompt) system.push(prompt);
  const cast = castBlock(fillCastText(input.cast, fill));
  if (cast) system.push(cast);

  const user: string[] = [];
  const notes = fill(input.notes);
  if (notes) user.push(`# Story notes\n${notes}`);
  const premise = fill(input.premise);
  if (premise) user.push(`# Premise\n${premise}`);
  const body = input.chapter ? lastWords(input.chapter.body, CHAPTER_TAIL_WORDS) : '';
  if (input.chapter && body) user.push(`# The end of Chapter ${input.chapter.number}\n${body}`);
  user.push(`For this picture, look at ${input.angle}.`);
  user.push(SCENE_INSTRUCTION);

  return [
    { role: 'system', content: system.join('\n\n') },
    { role: 'user', content: user.join('\n\n') },
  ];
}

/**
 * The prompt a story picture is painted from: the trimmed scene, a blank line, the trimmed scene style.
 * @param scene the scene the co-author wrote
 * @param style the saved style for story pictures
 */
export function scenePrompt(scene: string, style: string): string {
  return `${scene.trim()}\n\n${style.trim()}`;
}

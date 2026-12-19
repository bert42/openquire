import { expect, test } from 'bun:test';
import { CHAPTER_TAIL_WORDS, SCENE_ANGLES, SCENE_INSTRUCTION, buildSceneMessages, scenePrompt } from '../src/lib/server/pictures/scene';
import type { CastInput } from '../src/lib/server/cast/block';

const CAST: CastInput = { members: [{ name: 'Mara', tags: [], personality: 'Keeps the light.', looks: '', voice: '', layer: '' }], povName: 'Mara' };

/** The inputs of a scene request, with the given parts changed. */
function input(over: Partial<Parameters<typeof buildSceneMessages>[0]> = {}): Parameters<typeof buildSceneMessages>[0] {
  return {
    writerPrompt: 'You write with {{user}} about {{char}}.',
    cast: CAST,
    userName: 'the author',
    notes: '## Places\n- {{char}} keeps the lamp room',
    premise: 'A keeper alone on a rock.',
    chapter: { number: 3, body: 'The gulls came back at dawn.' },
    angle: SCENE_ANGLES[0]!,
    ...over,
  };
}

/** The user message of a scene request. */
const userText = (over: Partial<Parameters<typeof buildSceneMessages>[0]> = {}) => buildSceneMessages(input(over)).find((m) => m.role === 'user')!.content;

test('there are at least five angles, the spec examples among them', () => {
  expect(SCENE_ANGLES.length).toBeGreaterThanOrEqual(5);
  expect(SCENE_ANGLES.join('\n')).toContain('one object that matters');
  expect(SCENE_ANGLES.join('\n')).toContain('a threshold or a way out');
  expect(SCENE_ANGLES.join('\n')).toContain('what the place looks like empty');
});

test('the instruction asks for one paragraph and no people', () => {
  expect(SCENE_INSTRUCTION).toContain('no people');
  expect(SCENE_INSTRUCTION).toContain('one paragraph');
  expect(CHAPTER_TAIL_WORDS).toBe(1500);
});

test('the user message holds the notes, the premise, the chapter, the angle and the instruction', () => {
  const text = userText();
  expect(text).toContain('- Mara keeps the lamp room');
  expect(text).toContain('A keeper alone on a rock.');
  expect(text).toContain('Chapter 3');
  expect(text).toContain('The gulls came back at dawn.');
  expect(text).toContain(SCENE_ANGLES[0]!);
  expect(text).toContain(SCENE_INSTRUCTION);
  expect(text.indexOf(SCENE_INSTRUCTION)).toBeGreaterThan(text.indexOf('The gulls came back'));
});

test('the system message is the writer prompt with names filled, and the cast', () => {
  const system = buildSceneMessages(input()).find((m) => m.role === 'system')!.content;
  expect(system).toContain('You write with the author about Mara.');
  expect(system).toContain('Keeps the light.');
});

test('only the last 1,500 words of a longer chapter are sent, and the whole of a shorter one', () => {
  const words = Array.from({ length: 2000 }, (_, i) => `w${i}`);
  const text = userText({ chapter: { number: 7, body: words.join(' ') } });
  expect(text).not.toContain('w499 ');
  expect(text).toContain('w500 w501');
  expect(text).toContain('w1999');
  const short = Array.from({ length: 1500 }, (_, i) => `s${i}`).join(' ');
  expect(userText({ chapter: { number: 7, body: short } })).toContain(short);
});

test('no chapter: no chapter section; blank parts are left out', () => {
  const text = userText({ chapter: null, premise: '  ', notes: '' });
  expect(text).not.toContain('Chapter');
  expect(text).not.toContain('Premise');
  expect(text).not.toContain('notes');
  expect(text).toContain(SCENE_INSTRUCTION);
});

test('scenePrompt is the scene, a blank line and the style', () => {
  expect(scenePrompt('a', 'b')).toBe('a\n\nb');
});

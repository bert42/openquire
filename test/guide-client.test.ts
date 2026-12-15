import { expect, test } from 'bun:test';
import { GUIDE_STEPS, nextStep, pageStep, showMeHref } from '#lib/client/guide';
import type { GuideProgress, GuideStepKey } from '#lib/server/data';

const KEYS: GuideStepKey[] = ['connection', 'models', 'character', 'story', 'generate', 'edit', 'save'];

/**
 * A progress with the given steps done.
 * @param done the keys that are done
 * @param extra other fields to set
 */
function made(done: GuideStepKey[], extra: Partial<GuideProgress> = {}): GuideProgress {
  const steps = KEYS.map((key) => ({ key, done: done.includes(key) }));
  return { steps, finished: done.includes('save'), newestStoryId: done.includes('story') ? 7 : null, modelsTarget: 'writer', trial: null, onTrial: false, ...extra };
}

test('the steps and their labels are fixed', () => {
  expect(GUIDE_STEPS.map((s) => s.key)).toEqual(KEYS);
  expect(GUIDE_STEPS.map((s) => s.label)).toEqual([
    'Add a connection',
    'Choose the writer and editor models',
    'Pick a character',
    'Create a story',
    'Generate a chapter',
    'Edit it',
    'Save the chapter',
  ]);
  for (const s of GUIDE_STEPS) expect(s.hint.length).toBeGreaterThan(10);
});

test('nextStep is the first open step, and null when finished', () => {
  expect(nextStep(made([]))).toBe('connection');
  expect(nextStep(made(['connection', 'character']))).toBe('models');
  expect(nextStep(made(['connection', 'models', 'character', 'story']))).toBe('generate');
  expect(nextStep(made(KEYS))).toBeNull();
});

test('nextStep skips edit once save is done', () => {
  expect(nextStep(made(['connection', 'models', 'character', 'story', 'generate', 'save']))).toBeNull();
  expect(nextStep(made(['generate', 'story', 'save']))).toBe('connection');
  expect(nextStep(made(['connection', 'models', 'character', 'story', 'generate']))).toBe('edit');
});

test('showMeHref points each step at its page', () => {
  const p = made(['connection', 'models', 'character', 'story', 'generate', 'edit']);
  expect(showMeHref(p, 'connection')).toBe('/settings/connections?guide=connection');
  expect(showMeHref(p, 'character')).toBe('/characters?guide=character');
  expect(showMeHref(p, 'story')).toBe('/stories/new?guide=story');
  expect(showMeHref(p, 'generate')).toBe('/stories/7?guide=generate');
  expect(showMeHref(p, 'edit')).toBe('/stories/7?guide=edit');
  expect(showMeHref(p, 'save')).toBe('/stories/7?guide=save');
});

test('showMeHref for the models step follows modelsTarget', () => {
  expect(showMeHref(made(['connection']), 'models')).toBe('/settings/writer?guide=models');
  expect(showMeHref(made(['connection'], { modelsTarget: 'editor' }), 'models')).toBe('/settings/editor?guide=models');
});

test('a story step with no story sends the user to the earliest open step', () => {
  expect(showMeHref(made([]), 'save')).toBe('/settings/connections?guide=connection');
  expect(showMeHref(made([]), 'generate')).toBe('/settings/connections?guide=connection');
  expect(showMeHref(made(['connection', 'models', 'character']), 'save')).toBe('/stories/new?guide=story');
  expect(showMeHref(made(['connection', 'models', 'character']), 'generate')).toBe('/stories/new?guide=story');
  expect(showMeHref(made(['connection']), 'edit')).toBe('/settings/writer?guide=models');
});

test('edit and save need a generated draft: a story alone sends the user to Generate', () => {
  const p = made(['connection', 'models', 'character', 'story']);
  expect(showMeHref(p, 'generate')).toBe('/stories/7?guide=generate');
  expect(showMeHref(p, 'edit')).toBe('/stories/7?guide=generate');
  expect(showMeHref(p, 'save')).toBe('/stories/7?guide=generate');
});

test('a finished progress still gives every step a page', () => {
  const p = made(KEYS, { modelsTarget: 'editor' });
  expect(nextStep(p)).toBeNull();
  expect(showMeHref(p, 'models')).toBe('/settings/editor?guide=models');
  expect(showMeHref(p, 'save')).toBe('/stories/7?guide=save');
});

test('pageStep on the Characters page: create a story once a character exists and no story does', () => {
  const where = { page: 'characters' } as const;
  expect(pageStep(made([]), where)).toBeNull();
  expect(pageStep(made(['connection', 'models']), where)).toBeNull();
  // the earlier steps need not be done: a character and no story is enough
  expect(pageStep(made(['character']), where)).toEqual({ key: 'story', label: 'Create a story', hint: GUIDE_STEPS[3]!.hint, href: '/stories/new?guide=story', action: 'Create a story' });
  expect(pageStep(made(['connection', 'models', 'character', 'story']), where)).toBeNull();
});

test('pageStep on a story: generate, edit, save in turn, pointing at this story; nothing once finished', () => {
  const where = { page: 'story', storyId: 3 } as const;
  const base: GuideStepKey[] = ['connection', 'models', 'character', 'story'];
  expect(pageStep(made(['connection']), where)).toBeNull();
  expect(pageStep(made(base), where)).toMatchObject({ key: 'generate', label: 'Generate a chapter', href: '/stories/3?guide=generate', action: 'Show me' });
  expect(pageStep(made([...base, 'generate']), where)).toMatchObject({ key: 'edit', href: '/stories/3?guide=edit' });
  expect(pageStep(made([...base, 'generate', 'edit']), where)).toMatchObject({ key: 'save', href: '/stories/3?guide=save' });
  expect(pageStep(made([...base, 'generate', 'save']), where)).toBeNull();
  expect(pageStep(made(KEYS), where)).toBeNull();
});

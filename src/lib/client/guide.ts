import type { GuideProgress, GuideStepKey } from '#lib/server/data';

/** The browser-storage key that remembers the card was hidden. */
const HIDDEN_KEY = 'openquire.guide.hidden';

/** The seven steps in order: the key, the label the card shows, and the one-line hint shown by the ring. */
export const GUIDE_STEPS: { key: GuideStepKey; label: string; hint: string }[] = [
  { key: 'connection', label: 'Add a connection', hint: 'Add where your model lives: a local server or a provider, with its key.' },
  { key: 'models', label: 'Choose the writer and editor models', hint: 'Pick a connection and a model here; the writer and the editor each need one.' },
  { key: 'character', label: 'Pick a character', hint: 'Add a ready-made character to your library, or make your own.' },
  { key: 'story', label: 'Create a story', hint: 'Give the story a title and pick who is in it.' },
  { key: 'generate', label: 'Generate a chapter', hint: 'Say what the chapter should do in the Guide box, then press Generate.' },
  { key: 'edit', label: 'Edit it', hint: 'Change the draft where you want it different; the edit stays with the draft.' },
  { key: 'save', label: 'Save the chapter', hint: 'Press Accept to keep the draft as a chapter of the story.' },
];

/**
 * Whether a step is done.
 * @param progress the guide's progress
 * @param key the step
 */
function isDone(progress: GuideProgress, key: GuideStepKey): boolean {
  return progress.steps.find((s) => s.key === key)?.done === true;
}

/**
 * The step the card points at: the first step not done, with the edit step skipped once the chapter is saved. Null when
 * nothing is left to do.
 * @param progress the guide's progress
 */
export function nextStep(progress: GuideProgress): GuideStepKey | null {
  const saved = isDone(progress, 'save');
  for (const s of progress.steps) {
    if (s.done || (s.key === 'edit' && saved)) continue;
    return s.key;
  }
  return null;
}

/**
 * The page "Show me" opens for a step, with `?guide=<step>` so the page rings the element. A step that needs something
 * earlier (generate needs a story; edit and save need a generated draft) that is not done opens the earliest open step
 * in the fixed order instead.
 * @param progress the guide's progress
 * @param key the step asked for
 */
export function showMeHref(progress: GuideProgress, key: GuideStepKey): string {
  const needs: GuideStepKey[] = key === 'generate' ? ['story'] : key === 'edit' || key === 'save' ? ['story', 'generate'] : [];
  const story = progress.newestStoryId;
  if (needs.some((n) => !isDone(progress, n)) || (needs.length > 0 && story === null)) {
    const earliest = progress.steps.find((s) => !s.done)?.key ?? 'story';
    return earliest === key ? hrefOf(progress, 'story') : showMeHref(progress, earliest);
  }
  return hrefOf(progress, key);
}

/**
 * The address of a step's page, with no dependency check.
 * @param progress the guide's progress
 * @param key the step
 */
function hrefOf(progress: GuideProgress, key: GuideStepKey): string {
  switch (key) {
    case 'connection':
      return '/settings/connections?guide=connection';
    case 'models':
      return `/settings/${progress.modelsTarget}?guide=models`;
    case 'character':
      return '/characters?guide=character';
    case 'story':
      return '/stories/new?guide=story';
    default:
      return `/stories/${progress.newestStoryId}?guide=${key}`;
  }
}

/** Where a next-step strip is shown: the Characters page, or one story's workspace. */
export type StripPlace = { page: 'characters' } | { page: 'story'; storyId: number };

/** What a next-step strip shows: the step, its label and hint, where its button goes and the button's words. */
export type StripStep = { key: GuideStepKey; label: string; hint: string; href: string; action: string };

/**
 * The step a page's slim strip points at while the guide is unfinished, or null when the strip has nothing to say there.
 * On the Characters page: creating a story, once a character exists and no story does. On a story: generate, edit and
 * save in turn (edit is skipped once a chapter is saved), ringed on this story's own page.
 * @param progress the guide's progress
 * @param place the page asking
 */
export function pageStep(progress: GuideProgress, place: StripPlace): StripStep | null {
  if (progress.finished) return null;
  const step = (key: GuideStepKey) => GUIDE_STEPS.find((s) => s.key === key)!;
  if (place.page === 'characters') {
    if (!isDone(progress, 'character') || isDone(progress, 'story')) return null;
    const s = step('story');
    return { key: s.key, label: s.label, hint: s.hint, href: '/stories/new?guide=story', action: 'Create a story' };
  }
  if (!isDone(progress, 'story')) return null;
  const saved = isDone(progress, 'save');
  const open = (['generate', 'edit', 'save'] as const).find((k) => !isDone(progress, k) && !(k === 'edit' && saved));
  if (!open) return null;
  const s = step(open);
  return { key: s.key, label: s.label, hint: s.hint, href: `/stories/${place.storyId}?guide=${s.key}`, action: 'Show me' };
}

/** Whether the card was hidden in this browser; false when nothing is stored or storage is unavailable. */
export function guideHidden(): boolean {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Remembers that the card is hidden, or forgets it. A choice that cannot be stored still applies for the page.
 * @param hidden true to hide, false to show again
 */
export function setGuideHidden(hidden: boolean): void {
  try {
    if (hidden) localStorage.setItem(HIDDEN_KEY, '1');
    else localStorage.removeItem(HIDDEN_KEY);
  } catch {
    // not remembered
  }
}

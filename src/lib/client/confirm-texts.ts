/** The confirm questions of accepting a draft, a rework's Save and Discard, and the notes and cast suggestions, shared by the screens that ask them. */

/** Accept a draft that has nothing left to say about it. */
export const ACCEPT_CONFIRM = 'Accept this draft as the next chapter? This closes the current brainstorm thread.';

/** Accept a draft whose writer stopped before finishing it. */
export const INCOMPLETE_CONFIRM =
  'This draft is incomplete: the co-author stopped before finishing it. Accept it as the next chapter anyway? This closes the current brainstorm thread.';

/** Put in front of Accept's question on the workbench when the editor never checked the draft. */
export const UNCHECKED_NOTE = 'The editor has not read this draft.';

/**
 * The question the workbench's Accept as chapter asks: the incomplete-draft one or the plain one, with UNCHECKED_NOTE
 * in front when the editor never checked the draft.
 * @param opts incomplete: the writer stopped before finishing; checked: an editor check of the draft read well
 */
export function draftAcceptConfirm(opts: { incomplete: boolean; checked: boolean }): string {
  const question = opts.incomplete ? INCOMPLETE_CONFIRM : ACCEPT_CONFIRM;
  return opts.checked ? question : `${UNCHECKED_NOTE} ${question}`;
}

/** Discard a rework (from the review bar or the chapter page). */
export const DISCARD_REWORK_CONFIRM = 'Discard this rework? Its changes and history are deleted; the chapter stays as it is.';

/** Save a rework into a chapter that was changed since the rework started. */
export const CHAPTER_CHANGED_CONFIRM = 'The chapter was changed since this rework started. Save anyway and replace it?';

/**
 * The question Accept asks: the incomplete-draft one, else the one naming the open findings, else the plain one.
 * @param opts incomplete: the writer stopped before finishing; open: open findings that are not outdated
 */
export function acceptConfirm(opts: { incomplete: boolean; open: number }): string {
  if (opts.incomplete) return INCOMPLETE_CONFIRM;
  if (opts.open > 0) return `Accept this draft as the next chapter? ${opts.open} finding(s) are still open. This closes the current brainstorm thread.`;
  return ACCEPT_CONFIRM;
}

/**
 * Starting a notes or cast run over suggestions that are still undecided: they are dropped when the new run arrives.
 * @param n how many are undecided
 */
export function replaceSuggestionsConfirm(n: number): string {
  return `There ${n === 1 ? 'is 1 suggestion' : `are ${n} suggestions`} you have not decided on. Starting again drops ${n === 1 ? 'it' : 'them'} when the new ones arrive.`;
}

/**
 * Applying every applicable suggestion of the shown set at once.
 * @param n how many would be applied
 */
export function applyAllConfirm(n: number): string {
  return `Apply all ${n} suggestions to the story notes?`;
}

/** The question the notes history's main Restore asks; with changedSince, a sentence says those changes go too. */
export function restoreNotesConfirm(changedSince: boolean): string {
  return `Put the story notes back to how they were before these suggestions? The notes as they are now are kept in the list below.${changedSince ? ' The notes were changed since; those changes are undone too.' : ''}`;
}

/** The question a snapshot's Restore asks (the same, without the changed-since sentence). */
export const RESTORE_SNAPSHOT_CONFIRM = 'Put the story notes back to this version? The notes as they are now are kept in the list below.';

/**
 * The question a cast history entry's Restore asks; with changedSince, a sentence says the changes made since go too.
 * @param name the character's name
 * @param changedSince her texts were changed since the version was left
 */
export function restoreCastConfirm(name: string, changedSince: boolean): string {
  return `Put ${name}'s texts back to this version? The texts as they are now are kept in the list below.${changedSince ? ` ${name}'s texts were changed since; those changes are undone too.` : ''}`;
}

/**
 * Asked before a chapter is moved to the trash (the chapter page's Delete and the storyline's ✕).
 * @param title the chapter's title
 */
export function deleteChapterConfirm(title: string): string {
  return `Delete "${title}"? It moves to the trash and can be restored.`;
}

/** The question the gallery viewer's Delete asks. */
export function deleteGalleryPictureConfirm(): string {
  return 'Delete this picture from the gallery? This cannot be undone.';
}

/** The confirm questions of accepting a draft, a rework's Save and Discard, and the notes suggestions, shared by the screens that ask them. */

/** Accept a draft that has nothing left to say about it. */
export const ACCEPT_CONFIRM = 'Accept this draft as the next chapter? This closes the current brainstorm thread.';

/** Accept a draft whose writer stopped before finishing it. */
export const INCOMPLETE_CONFIRM =
  'This draft is incomplete: the co-author stopped before finishing it. Accept it as the next chapter anyway? This closes the current brainstorm thread.';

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
 * Starting a notes run over suggestions that are still undecided: they are dropped when the new run arrives.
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

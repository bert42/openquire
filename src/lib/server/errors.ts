import { LlmError } from './llm/client';
import { NotConfiguredError } from './models/settings';
import { PicturesNotConfiguredError } from './pictures/settings';
import { DraftError } from './workbench/drafts';
import type { Database } from 'bun:sqlite';
import type { RefusalCode } from '#lib/results/scopes';
import { BusyError, DraftBusyError, PictureBusyError, StoryBusyError, busyError } from './workbench/generations';

/** Shown when an action needs a thread that has a generation pending or streaming. */
export const BUSY_TEXT = 'The co-author is still writing. Wait for it or press Stop.';
/** Shown when an action needs a thread whose live generation is an editor check. */
export const EDITOR_BUSY_TEXT = 'The editor is still reading. Wait for it or press Stop.';
/** Shown when an action targets a thread whose draft was already accepted as a chapter. */
export const ACCEPTED_TEXT = 'This chapter was already accepted; reload the page';
/** Shown when an action targets a rework whose text was already saved to its chapter. */
export const REWORK_SAVED_TEXT = 'This rework was already saved; reload the page';
/** Shown when the draft's text or a run on it is asked for while a writer rewrite awaits a decision. */
export const REWRITE_PENDING_TEXT = 'Decide on the rewrite first: use it, try again or discard it.';
/** Shown when a brainstorm, guide or draft-version action targets a rework thread. */
export const REWORK_THREAD_TEXT = 'This is a rework; it has no brainstorm or guide.';
/** Shown when a whole-text write was based on a step that is no longer the draft's latest (another tab changed it). */
export const STALE_TEXT_TEXT = 'This text was changed elsewhere. Reload the page; your typing is still in the box.';
/** Shown when Generate is pressed while the story's generate instruction is blank. */
export const NO_TEMPLATE_TEXT = 'The generate instruction is empty; set it in story settings';
/** Shown when a story-scoped run (a notes run, a cast run or a plan ask) is asked for while the story has a notes run live. */
export const NOTES_BUSY_TEXT = 'The editor is still reading for the notes. Wait for it or press Stop.';
/** Shown when a story-scoped run (a notes run, a cast run or a plan ask) is asked for while the story has a plan ask live. */
export const PLAN_BUSY_TEXT = 'The co-author is still looking ahead for the plan. Wait for it or press Stop.';
/** Shown when a story-scoped run (a notes run, a cast run or a plan ask) is asked for while the story has a cast run live. */
export const CAST_BUSY_TEXT = 'The editor is still reading for the cast. Wait for it or press Stop.';

/**
 * What a user error adds to its message: the form field it belongs to, a link that helps fix it, or a code the page
 * acts on ('chapter-changed': saving a rework would overwrite a newer chapter text, so the page offers to overwrite;
 * 'pending': starting a notes or cast run over undecided suggestions, so the page confirms and starts again with replace=1)
 * and, with 'pending', how many are undecided.
 */
export type UserErrorExtra = { field?: string; link?: { href: string; label: string }; code?: RefusalCode; count?: number };

/** A refusal the user can act on. Its message is shown as is; status is the HTTP status a route answers with. */
export class UserError extends Error {
  /**
   * @param message the text shown to the user
   * @param status the HTTP status for the refusal
   * @param extra the offending form field, a link that helps fix the problem, or a code the page acts on
   */
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 413 | 429 | 502,
    readonly extra?: UserErrorExtra,
  ) {
    super(message);
    this.name = 'UserError';
  }
}

/**
 * The refusal for a busy thread: the editor's sentence while a check runs, the co-author's otherwise; a check or a
 * rewrite also links to its draft's review screen (where its Stop is), unless the refusal is shown on that screen.
 * @param e the busy error (with the live run's kind and draft)
 * @param here the draft whose review screen asks, if any
 */
export function busyRefusal(e: BusyError, here?: number): UserError {
  const text = e.kind === 'check' ? EDITOR_BUSY_TEXT : BUSY_TEXT;
  const draftId = e.kind === 'check' || e.kind === 'rewrite' ? e.reviewDraftId : null;
  return draftId !== null && draftId !== here ? new UserError(text, 409, { link: { href: `/review/${draftId}`, label: 'open the review' } }) : new UserError(text, 409);
}

/**
 * Refuses (busyRefusal) while the thread has a live generation.
 * @param db open database
 * @param threadId thread id
 * @param here the draft whose review screen asks, if any (no link to itself)
 * @throws UserError 409 when the thread is busy
 */
export function refuseBusy(db: Database, threadId: number, here?: number): void {
  const busy = busyError(db, threadId);
  if (busy) throw busyRefusal(busy, here);
}

/**
 * The refusal for a story whose story-scoped run is live: the sentence of the live run's kind, with a link to its page
 * (the plan for a plan ask, the cast for a cast run, the notes otherwise).
 * @param e the story busy error (with the live run's kind)
 */
function storyBusyRefusal(e: StoryBusyError): UserError {
  if (e.kind === 'plan') return new UserError(PLAN_BUSY_TEXT, 409, { link: { href: `/stories/${e.storyId}/plan`, label: 'open the plan' } });
  if (e.kind === 'cast') return new UserError(CAST_BUSY_TEXT, 409, { link: { href: `/stories/${e.storyId}/cast`, label: 'open the cast' } });
  return new UserError(NOTES_BUSY_TEXT, 409, { link: { href: `/stories/${e.storyId}/notes`, label: 'open the notes' } });
}

/**
 * Maps an error thrown by the engine to the refusal shown to the user, or null for an unexpected error (a bug or an
 * I/O failure, which routes treat as a 500).
 * @param e anything thrown
 */
export function toUserError(e: unknown): UserError | null {
  if (e instanceof UserError) return e;
  if (e instanceof BusyError) return busyRefusal(e);
  if (e instanceof StoryBusyError) return storyBusyRefusal(e);
  if (e instanceof DraftBusyError) return new UserError('The writer is still drafting this character. Wait for it or press Stop.', 409);
  if (e instanceof PictureBusyError) return new UserError('A picture is already being made for this character. Wait for it or press Stop.', 409);
  if (e instanceof NotConfiguredError) {
    return new UserError(`Set a connection and model for the ${e.role} first`, 400, {
      link: e.overridden
        ? { href: `/stories/${e.storyId}/${e.role}`, label: `open this story's ${e.role} settings` }
        : { href: `/settings/${e.role}`, label: `open the ${e.role} settings` },
    });
  }
  if (e instanceof PicturesNotConfiguredError) {
    return new UserError(e.message, 400, { link: { href: '/settings/pictures', label: 'Settings → Pictures' } });
  }
  if (e instanceof LlmError) return new UserError(e.message, 400);
  if (e instanceof DraftError) return new UserError(e.message, 409);
  return null;
}

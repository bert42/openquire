import type { ActionResult, SubmitFunction } from '$app/forms';
import { isRefusal, type Notice, type Refusal } from '#lib/results/scopes';
import { toast } from './toast';

/**
 * The notices already shown, so a notice seen by two readers (the button and the page) is shown once. This relies on
 * SvelteKit handing both readers the same object (page.form and the form prop are both result.data, unproxied); if a
 * later version wraps one of them, a notice would show twice.
 */
const shown = new WeakSet<object>();

/**
 * Whether a value is a notice: a message and a toast category.
 * @param v anything
 */
function isNotice(v: unknown): v is Notice {
  if (typeof v !== 'object' || v === null) return false;
  const n = v as { message?: unknown; category?: unknown };
  return typeof n.message === 'string' && (n.category === 'success' || n.category === 'error' || n.category === 'info');
}

/**
 * Shows the notice of an action's answer (its `notice`) as a toast, once: the same answer handed here again (by the
 * button that sent the form and by the page that applied the result) shows nothing more.
 * @param data the success's data (result.data, page.form), or anything else
 */
export function showNotice(data: unknown): void {
  const notice = typeof data === 'object' && data !== null ? (data as { notice?: unknown }).notice : undefined;
  if (!isNotice(notice) || shown.has(notice)) return;
  shown.add(notice);
  toast(notice);
}

/** The event a form hears when submitting's before cancelled its post (ActionButton then stops waiting). */
export const SUBMIT_CANCELLED = 'openquire:submit-cancelled';

/** What happens around one form post; see submitting. */
export type SubmitOptions = {
  /**
   * Before the post (save a box first, say); answering false cancels it, and the form hears SUBMIT_CANCELLED so the
   * button that sent it stops waiting.
   */
  before?: (input: Parameters<SubmitFunction>[0]) => unknown;
  /** Reset the form after a success (SvelteKit's default); off unless asked, so typed values stay. */
  reset?: boolean;
  /** A refusal stays on this page: SvelteKit would otherwise go to the action's own path (and drop the query). */
  stay?: boolean;
  /** Called with the generation id a success answers with (a run the page follows at once). */
  follow?: (generationId: number) => void;
  /** Called once the result is in, before it is applied. */
  onResult?: (result: ActionResult) => void;
  /** Called after the result is applied (the page re-read) and its notice shown. */
  after?: (result: ActionResult) => unknown;
};

/**
 * The SubmitFunction of a form: notes the result in `refusals` (when given), follows a started run, applies the result
 * (the page is re-read after a success) and shows a success's notice.
 * @param options what to do around the post; refusals keeps the refusal of the post
 */
export function submitting(options: SubmitOptions & { refusals?: { note(result: ActionResult): void } } = {}): SubmitFunction {
  const { before, reset = false, stay = false, follow, onResult, after, refusals } = options;
  return async (input) => {
    if (before && (await before(input)) === false) {
      input.formElement.dispatchEvent(new CustomEvent(SUBMIT_CANCELLED));
      return input.cancel();
    }
    return async ({ result, update }) => {
      refusals?.note(result);
      const id = result.type === 'success' ? result.data?.generationId : undefined;
      if (typeof id === 'number') follow?.(id);
      onResult?.(result);
      await update(stay && result.type === 'failure' ? { reset, navigate: false } : { reset });
      if (result.type === 'success') showNotice(result.data);
      await after?.(result);
    };
  };
}

/** The refusal of a block's last action, kept by the block; see createRefusals. */
export type Refusals<S extends string> = {
  /** The refusal of the last result, or null. */
  readonly current: Refusal<S> | null;
  /**
   * The refusal of the last result if it belongs to this place, else null.
   * @param scope the place asking
   */
  for(scope: S): Refusal<S> | null;
  /**
   * Notes an action's result: a refusal is kept until the next result, anything else clears it.
   * @param result the action's result
   */
  note(result: ActionResult): void;
  /**
   * Sets the refusal by hand (one decided in the browser), or clears it with null.
   * @param refusal the refusal, or null
   */
  set(refusal: Refusal<S> | null): void;
  /**
   * The SubmitFunction of a form whose refusal is kept here (submitting with these refusals).
   * @param options what to do around the post
   */
  submit(options?: SubmitOptions): SubmitFunction;
};

/**
 * The refusals of a page or block, kept in its own state rather than read from page.form, which an invalidation
 * running at the same time (an autosave's) clears. Name the page's scope type: `createRefusals<ReviewScope>()`, so
 * asking for a scope the page does not have does not compile. Needs a component (or an effect root) only to be
 * reactive; the methods do not depend on `this`, so `refusals.note` can be handed on as it is.
 */
export function createRefusals<S extends string>(): Refusals<S> {
  let current = $state.raw<Refusal<S> | null>(null);
  const note = (result: ActionResult): void => {
    current = result.type === 'failure' && isRefusal(result.data) ? (result.data as Refusal<S>) : null;
  };
  const refusals: Refusals<S> = {
    get current() {
      return current;
    },
    for: (scope) => (current?.scope === scope ? current : null),
    note,
    set: (refusal) => {
      current = refusal;
    },
    submit: (options = {}) => submitting({ ...options, refusals: { note } }),
  };
  return refusals;
}

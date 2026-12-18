import type { SubmitFunction } from '$app/forms';

/** What can change the saved guide from the story page: an Ideas add or removal, a Generate (or Regenerate), a Use in guide / Use as guide. */
export type GuideWriter = 'ideas' | 'generate' | 'use';

/** The story page's one gate for "a guide change is in flight"; see createGuideGate. */
export type GuideGate = {
  /** The writer whose post is out, or null when none is. */
  readonly holder: GuideWriter | null;
  /**
   * Takes the gate for a writer.
   * @param writer who is about to post the guide
   * @returns false when another post (or the same writer's) is already out
   */
  take(writer: GuideWriter): boolean;
  /**
   * Lets the gate go, if this writer holds it.
   * @param writer who took it
   */
  release(writer: GuideWriter): void;
  /**
   * Wraps a form's SubmitFunction: the post is cancelled while the gate is held, else the gate is held from the submit
   * until the result is applied (the page re-read), or until the post is cancelled or throws.
   * @param writer who posts
   * @param submit the form's own SubmitFunction
   */
  guard(writer: GuideWriter, submit: SubmitFunction): SubmitFunction;
};

/**
 * The gate the story page holds for the posts that send the guide text the page currently holds (Generate, Use in
 * guide, Use as guide, and the Ideas tab's "+", "−" and "+ all"). Each of them posts the page's copy of the guide, which
 * is the old text until the page is re-read after another of them, so only one may be out at a time: the others are
 * disabled (or refused) while it is held. Needs a component (or an effect root) only to be reactive.
 */
export function createGuideGate(): GuideGate {
  let holder = $state<GuideWriter | null>(null);

  const take = (writer: GuideWriter): boolean => {
    if (holder !== null) return false;
    holder = writer;
    return true;
  };
  const release = (writer: GuideWriter): void => {
    if (holder === writer) holder = null;
  };

  return {
    get holder() {
      return holder;
    },
    take,
    release,
    guard: (writer, submit) => async (input) => {
      if (!take(writer)) return input.cancel();
      let cancelled = false;
      const cancel = (): void => {
        cancelled = true;
        release(writer);
        input.cancel();
      };
      let back: Awaited<ReturnType<SubmitFunction>>;
      try {
        back = await submit({ ...input, cancel });
      } catch (e) {
        release(writer);
        throw e;
      }
      if (cancelled) return back;
      return async (opts) => {
        try {
          if (typeof back === 'function') await back(opts);
          else await opts.update();
        } finally {
          release(writer);
        }
      };
    },
  };
}

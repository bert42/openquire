import type { AskState } from '#lib/server/data';

/**
 * The sentence for an ask that failed (the Plan page's ask bar and the Story page's Ideas tab say the same), or null
 * when the latest ask did not fail.
 * @param ask the ask bar's state: the failure, whether the writer answered in prose, and the error of a failed run
 */
export function askFailureText(ask: Pick<AskState, 'failure' | 'prose' | 'error'>): string | null {
  if (ask.failure === 'unreadable') {
    return ask.prose ? 'The writer wrote text instead of directions. Ask again, or keep what it wrote as a draft.' : "The writer's reply could not be read as directions. Ask again.";
  }
  if (ask.failure === 'cut') return "The reply was cut off before it finished. Raise the writer's output limit, or ask for fewer chapters.";
  if (ask.failure === 'error') return ask.error ?? 'The ask failed.';
  return null;
}

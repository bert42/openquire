import type { TrialStatus } from '#lib/server/policy/trial';

/** What the free trial gives, in words. */
const TRIAL_GIVES = '1 brainstorm answer, 1 chapter and 1 editor check';

/**
 * What is left of the free trial, in words: the kinds still left, such as "1 brainstorm answer, 1 chapter and 1 editor
 * check", "1 chapter and 1 editor check" or "1 editor check", or null when none is left. A run in flight counts as left;
 * a used or spent kind does not.
 * @param status the trial's status
 */
export function trialLeft(status: TrialStatus): string | null {
  const open = (s: TrialStatus['brainstorm']) => s === 'left' || s === 'running';
  const parts: string[] = [];
  if (open(status.brainstorm)) parts.push('1 brainstorm answer');
  if (open(status.chapter)) parts.push('1 chapter');
  if (open(status.check)) parts.push('1 editor check');
  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/**
 * The notice the global writer settings show while the trial is what a brainstorm or a chapter would use.
 * @param status the trial's status
 */
export function trialNotice(status: TrialStatus): string {
  const left = trialLeft(status);
  return left === null ? 'The free trial is used. Add a connection to keep writing.' : `Using the free trial: ${TRIAL_GIVES}. Left: ${left}.`;
}

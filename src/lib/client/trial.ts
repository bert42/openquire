import type { TrialStatus } from '#lib/server/policy/trial';

/**
 * What is left of the free trial, in words: "1 brainstorm answer and 1 chapter", "1 brainstorm answer", "1 chapter", or
 * null when neither is left. A run in flight counts as left; a used or spent kind does not.
 * @param status the trial's status
 */
export function trialLeft(status: TrialStatus): string | null {
  const parts: string[] = [];
  if (status.brainstorm === 'left' || status.brainstorm === 'running') parts.push('1 brainstorm answer');
  if (status.chapter === 'left' || status.chapter === 'running') parts.push('1 chapter');
  return parts.length ? parts.join(' and ') : null;
}

/**
 * The notice the global writer settings show while the trial is what a brainstorm or a chapter would use.
 * @param status the trial's status
 */
export function trialNotice(status: TrialStatus): string {
  const left = trialLeft(status);
  return left === null ? 'The free trial is used. Add a connection to keep writing.' : `Using the free trial: 1 brainstorm answer and 1 chapter. Left: ${left}.`;
}

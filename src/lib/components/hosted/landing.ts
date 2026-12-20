/** What the landing page says about the way in, kept apart from the page so a test can read it without a browser. */

/** Under **Try it** when a free trial is configured. */
export const TRIAL_LINE = 'One brainstorm answer, one short chapter and one editor check are free. After that, bring your own API key (OpenRouter, OpenAI or any compatible provider).';

/** Under **Try it** when there is no trial. */
export const NO_TRIAL_LINE = 'Bring your own API key (OpenRouter, OpenAI or any compatible provider).';

/**
 * The line under **Try it**.
 * @param trial whether a free trial is configured
 */
export function tryLine(trial: boolean): string {
  return trial ? TRIAL_LINE : NO_TRIAL_LINE;
}

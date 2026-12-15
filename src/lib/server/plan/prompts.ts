/** The fixed instruction for a plan ask; the page cannot edit it, so the reply shape stays readable. */
export const PLAN_INSTRUCTION =
  'You are planning a story with its author. Reply with exactly one JSON object and nothing else: ' +
  '{"directions":[{"title":"a short one-line title","pitch":"what this direction does and why it is interesting, one to three sentences","chapters":[{"title":"a short chapter title","beats":["a concrete thing that happens","and another"]}]}]}. ' +
  'Give 3 directions that differ from one another in kind, not in detail, and are specific to this story. ' +
  'Each direction has as many chapters as the author asks for. They come after the chapters listed under "Planned ahead" when there are any, otherwise after the last written chapter, unless the author says otherwise. ' +
  'When the author asks for an ending, the last chapter must end the story. ' +
  'Each chapter has 2 to 4 short concrete beats, never the chapter prose. ' +
  'Write only new chapters: never repeat a chapter that is already written. ' +
  'Never a romantic or sexual direction involving anyone under 18. ' +
  'Before you finish, make sure every bracket and brace you opened is closed.';

/**
 * The request sent with an ask: what to plan, how many chapters, and the author's lean when there is one.
 * @param kind next chapters or the ending
 * @param count how many chapters the ask covers (2–6)
 * @param lean the author's optional direction, as typed
 */
export function planRequest(kind: 'next' | 'ending', count: number, lean: string): string {
  const ask = kind === 'next' ? `Where could this story go over the next ${count} chapters?` : `How could this story come to an end in about ${count} chapters, with the last chapter ending it?`;
  const hint = lean.trim();
  return hint === '' ? ask : `${ask}\n\nLean toward: ${hint}`;
}

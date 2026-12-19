export type Candidate = { title: string; body: string; include: boolean };

import { extractTitle } from '#lib/text/titles';

const H1 = /^#\s+\S/;

/** Builds a candidate whose title comes from its heading, or from its place in the list. */
export function candidate(body: string, index: number): Candidate {
  return { title: extractTitle(body) ?? `Chapter ${index + 1}`, body, include: true };
}

/**
 * Turns pasted or uploaded text into chapter candidates.
 * @param text Markdown or plain text
 * @param mode 'whole' keeps one chapter; 'split' starts a new chapter at every level-1 heading
 */
export function splitText(text: string, mode: 'whole' | 'split'): Candidate[] {
  if (mode === 'whole') return [candidate(text, 0)];
  const parts: string[][] = [[]];
  for (const line of text.split('\n')) {
    if (H1.test(line)) parts.push([]);
    parts[parts.length - 1]!.push(line);
  }
  return parts
    .map((lines) => lines.join('\n'))
    .filter((body) => body.trim() !== '')
    .map((body, i) => candidate(body, i));
}

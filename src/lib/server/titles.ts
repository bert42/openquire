const HEADING = /^#{1,3}\s+(.+?)\s*#*$/;

/** Index of the heading line within the first five non-empty lines, or -1. */
function headingIndex(lines: string[]): number {
  let seen = 0;
  for (let i = 0; i < lines.length && seen < 5; i++) {
    if (lines[i]!.trim() === '') continue;
    seen++;
    if (HEADING.test(lines[i]!.trim())) return i;
  }
  return -1;
}

/**
 * Finds the chapter title: the first Markdown heading (levels 1 to 3) among the first five non-empty lines.
 * @param body chapter Markdown
 * @returns the heading text, or null when there is none
 */
export function extractTitle(body: string): string | null {
  const lines = body.split('\n');
  const i = headingIndex(lines);
  return i < 0 ? null : lines[i]!.trim().match(HEADING)![1]!;
}

/**
 * Removes the title heading line (when one is found) and the blank lines after it.
 * @param body chapter Markdown
 * @returns the body without its heading
 */
export function stripLeadingHeading(body: string): string {
  const lines = body.split('\n');
  const i = headingIndex(lines);
  if (i < 0) return body;
  let j = i + 1;
  while (j < lines.length && lines[j]!.trim() === '') j++;
  return [...lines.slice(0, i), ...lines.slice(j)].join('\n');
}

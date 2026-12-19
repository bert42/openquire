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

/**
 * Writes a title into the chapter text as its heading line: the found heading keeps its level and gets the new text,
 * a text without one gets a level 1 heading on top, and an empty title takes the heading away (the chapter is then
 * "Chapter N" again). Line breaks and runs of spaces in the title become one space.
 * @param body chapter Markdown
 * @param title the new title
 * @returns the body with that title as its heading
 */
export function setTitle(body: string, title: string): string {
  const text = title.replace(/\s+/g, ' ').trim();
  if (text === '') return stripLeadingHeading(body);
  const lines = body.split('\n');
  const i = headingIndex(lines);
  if (i < 0) {
    const rest = body.replace(/^\s*\n/, '');
    return rest.trim() === '' ? `# ${text}\n` : `# ${text}\n\n${rest}`;
  }
  lines[i] = `${lines[i]!.trim().match(/^#{1,3}/)![0]} ${text}`;
  return lines.join('\n');
}

/** The notes' heading rule, shared by the suggestions engine and the Workbench's strip. Pure, no dependencies. */

/** One heading of a notes text: the line as written (without a trailing carriage return) and its 0-based line number. */
export type NoteHeading = { text: string; line: number };

/** A list marker at the start of a line (after optional indentation). */
const LIST = /^([ \t]*)([-*•]\s+|\d+[.)]\s+)/;

/** A line that starts a section by its shape. */
const ATX_HEADING = /^#{1,6} /;

/** A line that is wholly bold, with an optional trailing colon. */
const BOLD_HEADING = /^\*\*[^*]+\*\*:?$/;

/** The line without its carriage return. */
const core = (line: string): string => (line.endsWith('\r') ? line.slice(0, -1) : line);

/** Whether a line is blank (a carriage return does not count). */
const blank = (line: string): boolean => core(line).trim() === '';

/** Whether a line starts with a list marker, possibly indented. */
const listLine = (line: string): boolean => LIST.test(core(line));

/**
 * The indexes of the lines that are headings, in order: a hash heading, a wholly bold name, a line ending in a colon,
 * or a name over a blank line and a list. Indented lines and list lines are never headings.
 * @param lines the notes split on '\n', carriage returns still attached
 */
export function noteHeadingLines(lines: string[]): number[] {
  const found: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = core(lines[i]!);
    if (blank(line) || line !== line.trimStart() || listLine(line)) continue;
    let heading = ATX_HEADING.test(line) || BOLD_HEADING.test(line) || line.trimEnd().endsWith(':');
    if (!heading) {
      // a name over a blank line and a list is a heading too ("SETTING", blank, bullets)
      let j = i + 1;
      while (j < lines.length && blank(lines[j]!)) j++;
      heading = j < lines.length && listLine(lines[j]!) && !line.trimEnd().endsWith('.');
    }
    if (heading) found.push(i);
  }
  return found;
}

/**
 * The notes' headings in order, by the rule the notes suggestions use.
 * @param notes the notes text
 */
export function noteHeadings(notes: string): NoteHeading[] {
  const lines = notes.split('\n');
  return noteHeadingLines(lines).map((line) => ({ text: core(lines[line]!), line }));
}

/**
 * The chip label of a heading: leading #s, surrounding * and a trailing colon removed, trimmed.
 * @param text a heading line as written
 */
export function headingLabel(text: string): string {
  return text
    .trim()
    .replace(/^#+\s*/, '')
    .trim()
    .replace(/:$/, '')
    .trim()
    .replace(/^\*+|\*+$/g, '')
    .trim();
}

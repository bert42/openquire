/** Pure text operations on a story's notes: one proposed change applied to the free text, or the text it would give. */

import { noteHeadingLines, noteHeadings } from '../../text/headings';

/** What a suggestion does to the notes. */
export type Op = 'add' | 'replace' | 'remove';

/** One proposed change. section: the heading to add under ('' = end of the notes); old: the existing line; next: the new line. */
export type Change = { op: Op; section: string; old: string; next: string };

/** A list marker at the start of a line (after optional indentation). */
const LIST = /^([ \t]*)([-*•]\s+|\d+[.)]\s+)/;

/** A line that starts a section by its shape. */
const ATX_HEADING = /^#{1,6} /;

/** A line that is wholly bold, with an optional trailing colon. */
const BOLD_HEADING = /^\*\*[^*]+\*\*:?$/;

/** A heading that a reply may name with its leading hashes and bold marks. */
const hashes = (line: string): string => (ATX_HEADING.exec(line)?.[0] ?? '').trimEnd();

/** The line without its carriage return. */
const core = (line: string): string => (line.endsWith('\r') ? line.slice(0, -1) : line);

/** Whether a line is blank (a carriage return does not count). */
const blank = (line: string): boolean => core(line).trim() === '';

/** Whether a line starts with a list marker, possibly indented. */
const listLine = (line: string): boolean => LIST.test(core(line));

/** A line's indentation. */
const indentOf = (line: string): string => /^[ \t]*/.exec(line)![0];

/** A line's trailing carriage return, when it has one. */
const eolOf = (line: string): string => (line.endsWith('\r') ? '\r' : '');

/** The newline the notes are written with: CRLF when they use it throughout, else LF. */
function newlineOf(notes: string): string {
  return notes.includes('\r\n') && !/[^\r]\n/.test(notes) ? '\r\n' : '\n';
}

/** The section-name key: hashes, bold marks, a trailing colon and outer spaces gone, spaces collapsed, case folded. */
function sectionKey(name: string): string {
  return name
    .trim()
    .replace(/^#+\s*/, '')
    .replace(/^\*+|\*+$/g, '')
    .trim()
    .replace(/:$/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** The line-match key: outer spaces gone, inner runs collapsed, a leading list marker ignored. Case is kept. */
function lineKey(line: string): string {
  return core(line)
    .trim()
    .replace(LIST, '')
    .replace(/\s+/g, ' ');
}

/** The notes' headings in order, as written. */
export function headings(notes: string): string[] {
  return noteHeadings(notes).map((h) => h.text);
}

/** The section a name means, or null when it is not given or does not match exactly one heading. */
function sectionRange(lines: string[], section: string): { start: number; end: number } | null {
  const want = sectionKey(section);
  if (want === '') return null;
  const found = noteHeadingLines(lines);
  const keys = found.map((i) => sectionKey(core(lines[i]!)));
  let at = found.find((_, k) => keys[k] === want);
  if (at === undefined) {
    const candidates = found.filter((_, k) => keys[k]!.startsWith(want) || want.startsWith(keys[k]!));
    if (candidates.length !== 1) return null;
    at = candidates[0];
  }
  const start: number = at!;
  const next = found.find((i) => i > start);
  return { start, end: (next ?? lines.length) - 1 };
}

/** The index of the line that matches, looking inside the section first and then the whole notes; -1 when none. */
function findLine(lines: string[], old: string, range: { start: number; end: number } | null): number {
  const want = lineKey(old);
  if (want === '') return -1;
  if (range) {
    for (let i = range.start; i <= range.end; i++) if (lineKey(lines[i]!) === want) return i;
  }
  for (let i = 0; i < lines.length; i++) if (lineKey(lines[i]!) === want) return i;
  return -1;
}

/** The line as a single line (a reply's stray newline becomes a space). */
const flat = (line: string): string => line.replace(/\r?\n/g, ' ').replace(/[ \t]+$/, '');

/** `next` styled like an existing line: its indentation and list marker when it has none of its own, its carriage return. */
function restyle(next: string, oldLine: string): string {
  const old = core(oldLine);
  const oldIndent = indentOf(old);
  const oldMarker = LIST.exec(old)?.[2] ?? '';
  const text = flat(next);
  const ind = indentOf(text);
  let body = text.slice(ind.length);
  const ownMarker = LIST.test(body);
  if (!ownMarker && oldMarker !== '') body = oldMarker + body;
  const lead = ind === '' ? oldIndent : ind;
  return lead + body + eolOf(oldLine);
}

/** `next` with the section's list marker when it has none of its own. */
function withMarker(next: string, marker: string): string {
  const text = flat(next);
  const ind = indentOf(text);
  if (LIST.test(text.slice(ind.length))) return text;
  return ind + marker + text.slice(ind.length);
}

/** The heading for a new section, in the style of the notes' last heading. */
function newHeading(notes: string, section: string): string {
  const name = section
    .trim()
    .replace(/^#+\s*/, '')
    .replace(/^\*+|\*+$/g, '')
    .trim()
    .replace(/:$/, '')
    .trim();
  const last = headings(notes).at(-1);
  if (last === undefined) return `## ${name}`;
  const prefix = hashes(last);
  if (prefix !== '') return `${prefix} ${name}`;
  if (BOLD_HEADING.test(last)) return last.endsWith(':') ? `**${name}**:` : `**${name}**`;
  if (last.trimEnd().endsWith(':')) return `${name}:`;
  return name;
}

/**
 * Applies one change to the notes. A replace or a remove acts on the line's first occurrence inside the named section
 * when that section is found, else the first occurrence in the whole notes. Every other byte of the notes is kept (line
 * endings included).
 * @param notes the notes now
 * @param c the change
 * @returns the notes after the change, or null when it cannot be applied (the line is not there, an add or replace has
 *   a blank new line, or a replace/remove has a blank old line)
 */
export function applyChange(notes: string, c: Change): string | null {
  const lines = notes.split('\n');
  const next = flat(c.next ?? '');
  if (c.op === 'add') {
    if (next.trim() === '') return null;
    if (c.section.trim() === '') {
      // at the very end, after one newline
      if (notes === '') return next;
      return notes.endsWith('\n') ? notes + next : notes + newlineOf(notes) + next;
    }
    const range = sectionRange(lines, c.section);
    if (range) {
      let last = range.end;
      while (last > range.start && blank(lines[last]!)) last--;
      const marker = [...Array(last - range.start + 1).keys()]
        .map((k) => range.start + k)
        .reverse()
        .map((i) => LIST.exec(core(lines[i]!)))
        .find((m) => m !== null);
      const text = marker ? withMarker(next, marker[1]! + marker[2]!) : next;
      const eol = eolOf(lines[last]!);
      lines.splice(last + 1, 0, text.endsWith('\r') ? text : text + eol);
      return lines.join('\n');
    }
    // a new section, after one blank line, in the notes' heading style
    const heading = newHeading(notes, c.section);
    const existing = noteHeadingLines(lines);
    const spaced = existing.some((i) => i + 1 < lines.length && blank(lines[i + 1]!));
    const text = withMarker(next, '- ');
    const block = `${heading}${spaced ? '\n\n' : '\n'}${text}`;
    if (notes === '') return block;
    const two = /(?:\r?\n){2}$/.test(notes);
    const one = /\r?\n$/.test(notes);
    return notes + (two ? '' : one ? newlineOf(notes) : newlineOf(notes) + newlineOf(notes)) + block;
  }

  if (lineKey(c.old) === '') return null;
  const range = sectionRange(lines, c.section);
  const at = findLine(lines, c.old, range);
  if (at < 0) return null;
  if (c.op === 'replace') {
    if (next.trim() === '') return null;
    lines[at] = restyle(next, lines[at]!);
  } else {
    lines.splice(at, 1);
    // a removal that leaves two blank lines in a row leaves one
    if (at > 0 && at < lines.length && blank(lines[at - 1]!) && blank(lines[at]!)) lines.splice(at, 1);
  }
  return lines.join('\n');
}

/**
 * Where an add with this section goes: at the end (no section), under the matched heading, or under a new one.
 * @param notes the notes now
 * @param section the section the change names
 */
export function sectionState(notes: string, section: string): 'end' | 'found' | 'new' {
  if (section.trim() === '') return 'end';
  return sectionRange(notes.split('\n'), section) ? 'found' : 'new';
}

/**
 * Whether applyChange would succeed.
 * @param notes the notes now
 * @param c the change
 */
export function applicable(notes: string, c: Change): boolean {
  return applyChange(notes, c) !== null;
}

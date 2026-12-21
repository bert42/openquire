/** The numbers the summary lines are made of (see SummaryStanding in the server's summaries module). */
export type StandingNumbers = {
  on: boolean;
  full: number;
  total: number;
  older: number;
  summarised: number;
  missing: number;
};

/**
 * Where a story stands with its older chapters, as the Older chapters card says it.
 * @param s the story's standing
 */
export function standingLine(s: StandingNumbers): string {
  if (s.older === 0) return `No older chapters yet: the story has ${s.full} or fewer.`;
  const chapters = `${s.older} older ${s.older === 1 ? 'chapter' : 'chapters'}`;
  if (s.missing === 0) return `${chapters}, ${s.older === 1 ? 'summarised' : 'all summarised'}`;
  return `${chapters}: ${s.summarised} summarised, ${s.missing} not yet`;
}

/**
 * What the writer will get, as the Workspace says it beside the size meter; null when the story sends everything in
 * full (the switch is off, or no older chapter has a summary).
 * @param s the story's standing
 */
export function workspaceLine(s: StandingNumbers): string | null {
  if (!s.on || s.summarised === 0) return null;
  const firstFull = s.older + 1;
  const older = s.older === 1 ? 'Chapter 1 as a summary' : `Chapters 1–${s.older} as summaries`;
  const full = firstFull === s.total ? `${s.total} in full` : `${firstFull}–${s.total} in full`;
  const gap = s.missing === 0 ? '' : s.missing === 1 ? ' · 1 has no summary and goes in full' : ` · ${s.missing} have no summary and go in full`;
  return `${older}, ${full}${gap}`;
}

/**
 * What the editor is doing while it writes summaries.
 * @param run the live run: the chapter's number, whether it is part of a catch-up and how many chapters wait after it
 */
export function runningLine(run: { chapterNumber: number; chain: boolean; left: number }): string {
  const after = run.chain && run.left > 0 ? ` ${run.left} more after it.` : '';
  return `Summarising chapter ${run.chapterNumber}…${after}`;
}

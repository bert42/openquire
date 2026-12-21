/** How one chapter reaches the writer: in full, as its summary, or in full because it is older but has no summary. */
export type ChapterShare = 'full' | 'summary' | 'full-missing';

/** A story's choice about its older chapters: whether they go as summaries, and how many of the newest stay in full. */
export type OlderChapters = { on: boolean; full: number };

/**
 * Decides, for chapters in story order, which go in full and which as summaries. The newest `full` chapters are always
 * in full. An older chapter goes as its summary when it has one and in full when it has none ('full-missing'), so no
 * chapter is ever left out. With the switch off, with no older chapter, or when no older chapter has a summary, every
 * chapter is 'full': the request is then the one a story without the switch sends.
 * @param chapters the chapters in story order; only whether each has a summary matters
 * @param older the story's choice, or undefined for none (everything in full)
 */
export function chapterShares(chapters: readonly { summary?: string }[], older: OlderChapters | undefined): ChapterShare[] {
  const all: ChapterShare[] = chapters.map(() => 'full');
  if (!older?.on) return all;
  const olderCount = Math.max(0, chapters.length - Math.max(1, Math.floor(older.full)));
  const shares = chapters.map((c, i): ChapterShare => (i >= olderCount ? 'full' : (c.summary ?? '').trim() !== '' ? 'summary' : 'full-missing'));
  return shares.includes('summary') ? shares : all;
}

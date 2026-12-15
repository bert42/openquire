import type { Database } from 'bun:sqlite';
import { connections } from '../connections/repo';
import { castInputFor, threadPov } from '../cast/repo';
import { UserError } from '../errors';
import { renderMarkdown } from '../markdown';
import { stories } from '../stories/repo';
import { chapterNumber, chapters } from '../storyline/repo';
import * as workbench from '../workbench/actions';
import { genInfo, meterLevel, type GenInfo } from '../workbench/actions';
import { drafts } from '../workbench/drafts';
import { latestGenerationFor } from '../workbench/generations';
import { threads } from '../workbench/threads';
import * as checks from './checks';
import { locateQuote, splitText } from './paragraphs';
import { REWRITE_COLS, pendingRewrite, type RewriteRow } from './pending';
import { parseFindings, type Category, type Confidence } from './reply';
import * as rework from './rework';
import * as rewrites from './rewrites';
import { editorSettings } from '../models/settings';
import { steps, tokenOf, type StepKind } from './steps';

type Env = Record<string, string | undefined>;

/** One finding as the review screen shows it. */
export type FindingView = {
  id: number;
  /** Its number on the screen: the position in ReviewState.findings, from 1. */
  n: number;
  /** Where the quote is in the current text, else the paragraph the editor named (at most the last paragraph). */
  paragraph: number;
  quote: string;
  /** Whether the quote is found in the current text. */
  located: boolean;
  category: Category;
  /** 'possible': the editor was in doubt about it. */
  confidence: Confidence;
  title: string;
  explanation: string;
  patch: string | null;
  state: 'open' | 'kept' | 'fixed';
  /** Open, its quote was in the text its check read, and is no longer in the current text (never stored). */
  outdated: boolean;
};

/** Everything the review screen of one draft (next chapter or rework) shows, loaded in one go. */
export type ReviewState = {
  story: { id: number; title: string };
  kind: 'next' | 'rework';
  /** The draft thread's point-of-view member's name, or null for the narrator. */
  pov: string | null;
  /**
   * incomplete: its writer stopped before finishing it (aborted or failed), as the accept confirm says. base: the base
   * token of the latest step ("<id>.<rev>", steps.tokenOf), sent with the hand edit.
   */
  draft: { id: number; threadId: number; version: number; text: string; incomplete: boolean; base: string };
  /**
   * rework: the chapter; next: id null, number = the next chapter number, or once accepted the position of the chapter
   * the draft became.
   */
  chapter: { id: number | null; number: number; title: string | null };
  /** The thread is archived: the draft was accepted, or the rework saved. */
  closed: boolean;
  /** The blank lines before the first paragraph; `lead` + each paragraph's `source` + `gap` is the current text. */
  lead: string;
  /** The current text in paragraphs; html = renderMarkdown(source); gap = the exact separator after it (splitText). */
  paragraphs: { n: number; source: string; gap: string; html: string }[];
  /** Open and fixed in seq order, kept last. */
  findings: FindingView[];
  /** open counts open findings that are not outdated; outdated counts the others. */
  counts: { open: number; fixed: number; kept: number; outdated: number };
  /**
   * The newest check. stale: it read another step than the latest; reply only when the outcome is unreadable or cut;
   * found: how many findings its reply contained (before any equal to a kept or fixed one was skipped), only when ok;
   * reasoning: the model's reasoning text ('' when it gave none).
   */
  check: { id: number; outcome: 'ok' | 'unreadable' | 'cut' | null; generation: GenInfo | null; stale: boolean; reply: string | null; found: number | null; reasoning: string } | null;
  /** The rewrite awaiting a decision. */
  rewrite: { id: number; from: number; to: number; instruction: string; original: string; text: string; html: string; findingId: number | null; generation: GenInfo | null } | null;
  /** Newest first; current marks the latest. */
  steps: { id: number; seq: number; kind: StepKind; note: string; createdAt: string; current: boolean }[];
  editor: { configured: boolean; settingsHref: string; meter: { estimate: number; limit: number | null; level: 'ok' | 'warn' | 'over' | 'none' } };
  /** rework only: the chapter text changed since the rework started. */
  chapterChanged: boolean;
  /** /stories/<id> (next) or /chapters/<id> (rework). */
  backHref: string;
};

/**
 * The id of the story a draft belongs to, or null when there is no such draft.
 * @param db open database
 * @param draftId draft id
 */
function storyOfDraft(db: Database, draftId: number): number | null {
  const d = drafts.get(db, draftId);
  return d ? (threads.get(db, d.thread_id)?.story_id ?? null) : null;
}

/**
 * Refuses with a 404 unless the draft exists and its story is the owner's.
 * @param db open database
 * @param ownerId owning user
 * @param draftId draft id
 */
function assertOwnDraft(db: Database, ownerId: number, draftId: number): void {
  const storyId = storyOfDraft(db, draftId);
  if (storyId === null || !stories.get(db, ownerId, storyId)) throw new UserError('Draft not found', 404);
}

/**
 * Refuses with a 404 when the finding exists on someone else's draft. A finding that no longer exists is left to the
 * engine, which answers that it is gone (409).
 * @param db open database
 * @param ownerId owning user
 * @param findingId finding id
 */
function assertOwnFinding(db: Database, ownerId: number, findingId: number): void {
  const f = checks.findings.get(db, findingId);
  if (f) assertOwnDraft(db, ownerId, f.draft_id);
}

/**
 * Refuses with a 404 when the rewrite exists on someone else's draft; one that does not exist is left to the engine
 * (409, gone).
 * @param db open database
 * @param ownerId owning user
 * @param rewriteId rewrite id
 */
function assertOwnRewrite(db: Database, ownerId: number, rewriteId: number): void {
  const r = db.query(`SELECT ${REWRITE_COLS} FROM rewrites WHERE id = ?`).get(rewriteId) as RewriteRow | null;
  if (r) assertOwnDraft(db, ownerId, r.draft_id);
}

/**
 * Refuses with a 404 unless the chapter exists and its story is the owner's.
 * @param db open database
 * @param ownerId owning user
 * @param chapterId chapter id
 */
function assertOwnChapter(db: Database, ownerId: number, chapterId: number): void {
  const c = chapters.get(db, chapterId);
  if (!c || !stories.get(db, ownerId, c.story_id)) throw new UserError('Chapter not found', 404);
}

/** Where a finding's quote is in the text, or null. */
const locate = (text: string, f: checks.FindingRow) => locateQuote(text, f.paragraph, f.quote);

/**
 * The findings as shown: open and fixed in seq order, kept last, numbered in that order, each located in the text.
 * @param list the draft's findings in seq order
 * @param text the draft's current text
 * @param checked the text each check of the draft read (an outdated finding's quote was in it)
 */
function findingViews(list: checks.FindingRow[], text: string, checked: Map<number, string>): FindingView[] {
  const ordered = [...list.filter((f) => f.state !== 'kept'), ...list.filter((f) => f.state === 'kept')];
  const last = Math.max(1, splitText(text).paragraphs.length);
  return ordered.map((f, i) => {
    const at = locate(text, f);
    return {
      id: f.id,
      n: i + 1,
      // a stored paragraph the text no longer has (it got shorter) is shown at the last one, so the card is not lost
      paragraph: at?.paragraph ?? Math.min(f.paragraph, last),
      quote: f.quote,
      located: at !== null,
      category: f.category,
      confidence: f.confidence,
      title: f.title,
      explanation: f.explanation,
      patch: f.patch,
      state: f.state,
      outdated: checks.isOutdatedIn(text, f, checked),
    };
  });
}

/**
 * Loads the review screen of a draft. Opens its step history (the first visit back-fills an old draft).
 * @param db open database
 * @param env environment variables (passed on to the meter)
 * @param ownerId owning user
 * @param draftId draft id
 * @returns the state, or null when the draft does not exist, is someone else's, is still being written, or is a
 *   rework whose chapter is gone or in the trash
 */
export function state(db: Database, env: Env, ownerId: number, draftId: number): ReviewState | null {
  const d = drafts.get(db, draftId);
  if (!d) return null;
  const thread = threads.get(db, d.thread_id)!;
  const story = stories.get(db, ownerId, thread.story_id);
  if (!story) return null;
  const written = genInfo(latestGenerationFor(db, 'draft', d.id));
  if (written?.live) return null;
  const chapter = thread.kind === 'rework' ? chapters.get(db, thread.chapter_id!) : null;
  if (thread.kind === 'rework' && (!chapter || chapter.deleted_at !== null)) return null;

  const history = steps.list(db, d.id);
  const latest = history.at(-1)!;
  const text = latest.text;
  const findings = findingViews(checks.findings.list(db, d.id), text, checks.checkedTexts(db, d.id));
  const count = (pick: (f: FindingView) => boolean) => findings.filter(pick).length;
  const c = checks.latestCheck(db, d.id);
  const r = pendingRewrite(db, d.id);
  const settings = editorSettings.effective(db, story.id);
  const meter = checks.checkMeter(db, env, d.id);
  const povName = castInputFor(db, story.id, threadPov(db, thread).effectiveId).povName;
  const split = splitText(text);
  const became = thread.kind === 'next' && thread.chapter_id !== null ? chapters.get(db, thread.chapter_id) : null;
  return {
    story: { id: story.id, title: story.title },
    kind: thread.kind,
    pov: povName,
    draft: { id: d.id, threadId: thread.id, version: d.version, text, incomplete: written?.status === 'aborted' || written?.status === 'error', base: tokenOf(latest) },
    chapter: chapter ? { id: chapter.id, number: chapter.position, title: chapter.title } : { id: null, number: became?.position ?? chapterNumber(db, story.id), title: null },
    closed: thread.archived_at !== null,
    lead: split.lead,
    paragraphs: split.paragraphs.map((p) => ({ n: p.n, source: p.text, gap: p.gap, html: renderMarkdown(p.text) })),
    findings,
    counts: {
      open: count((f) => f.state === 'open' && !f.outdated),
      fixed: count((f) => f.state === 'fixed'),
      kept: count((f) => f.state === 'kept'),
      outdated: count((f) => f.outdated),
    },
    check: c
      ? {
          id: c.id,
          outcome: c.outcome,
          generation: genInfo(latestGenerationFor(db, 'check', c.id)),
          stale: c.step_id !== latest.id,
          reply: c.outcome === 'unreadable' || c.outcome === 'cut' ? c.reply : null,
          found: c.outcome === 'ok' ? parseFindings(c.reply, Number.MAX_SAFE_INTEGER).findings.length : null,
          reasoning: c.reasoning,
        }
      : null,
    rewrite: r
      ? {
          id: r.id,
          from: r.from_par,
          to: r.to_par,
          instruction: r.instruction,
          original: r.original,
          text: r.text,
          html: renderMarkdown(r.text),
          findingId: r.finding_id,
          generation: genInfo(latestGenerationFor(db, 'rewrite', r.id)),
        }
      : null,
    steps: history
      .map((s) => ({ id: s.id, seq: s.seq, kind: s.kind, note: s.note, createdAt: s.created_at, current: s.id === latest.id }))
      .reverse(),
    editor: {
      configured: settings.model !== null && settings.model !== '' && settings.connection_id !== null && connections.get(db, settings.connection_id) !== null,
      settingsHref: settings.story_id !== null ? `/stories/${story.id}/editor` : '/settings/editor',
      meter: { estimate: meter.estimate, limit: meter.limit, level: meterLevel(meter.estimate, meter.limit) },
    },
    chapterChanged: thread.kind === 'rework' ? rework.reworkChanged(db, d.id) : false,
    backHref: chapter ? `/chapters/${chapter.id}` : `/stories/${story.id}`,
  };
}

/**
 * Starts an editor check of the owner's draft (see checks.startCheck).
 * @param db open database
 * @param env environment variables
 * @param ownerId owning user
 * @param draftId draft id
 * @throws UserError 404 unless the draft is the owner's; otherwise as startCheck
 */
export function check(db: Database, env: Env, ownerId: number, draftId: number): { checkId: number; generationId: number } {
  assertOwnDraft(db, ownerId, draftId);
  return checks.startCheck(db, env, draftId);
}

/**
 * Applies a finding's patch on the owner's draft (see checks.applyPatch).
 * @param db open database
 * @param ownerId owning user
 * @param findingId finding id
 * @throws UserError 404 when the finding is on someone else's draft; otherwise as applyPatch
 */
export function applyPatch(db: Database, ownerId: number, findingId: number): void {
  assertOwnFinding(db, ownerId, findingId);
  checks.applyPatch(db, findingId);
}

/**
 * Keeps a finding as it is, or reopens it (see checks.setKept).
 * @param db open database
 * @param ownerId owning user
 * @param findingId finding id
 * @param kept true to keep, false to reopen
 * @throws UserError 404 when the finding is on someone else's draft; otherwise as setKept
 */
export function setKept(db: Database, ownerId: number, findingId: number, kept: boolean): void {
  assertOwnFinding(db, ownerId, findingId);
  checks.setKept(db, findingId, kept);
}

/**
 * Goes back to an earlier step of the owner's draft (see checks.goBack).
 * @param db open database
 * @param ownerId owning user
 * @param draftId draft id
 * @param stepId the step to return to
 * @throws UserError 404 unless the draft is the owner's; otherwise as goBack
 */
export function goBack(db: Database, ownerId: number, draftId: number, stepId: number): void {
  assertOwnDraft(db, ownerId, draftId);
  checks.goBack(db, draftId, stepId);
}

/**
 * Saves a hand edit of the owner's draft (the workbench's saveDraftEdit).
 * @param db open database
 * @param ownerId owning user
 * @param draftId draft id
 * @param text the edited text
 * @param base the base token the box knows ("<id>.<rev>"; "0": no step yet); null when none was sent (refused);
 *   undefined: no check
 * @returns the base token after the save
 * @throws UserError 404 unless the draft is the owner's; otherwise as saveDraftEdit
 */
export function saveText(db: Database, ownerId: number, draftId: number, text: string, base?: string | null): { base: string } {
  assertOwnDraft(db, ownerId, draftId);
  return workbench.saveDraftEdit(db, draftId, text, base);
}

/**
 * Starts the writer's rewrite of a paragraph run of the owner's draft (see rewrites.startRewrite).
 * @param db open database
 * @param env environment variables
 * @param ownerId owning user
 * @param draftId draft id
 * @param input the run, what to change, and the finding it was started from
 * @throws UserError 404 unless the draft is the owner's; otherwise as startRewrite
 */
export function startRewrite(db: Database, env: Env, ownerId: number, draftId: number, input: { from: number; to: number; instruction: string; findingId?: number }): { rewriteId: number; generationId: number } {
  assertOwnDraft(db, ownerId, draftId);
  return rewrites.startRewrite(db, env, draftId, input);
}

/**
 * Uses a finished rewrite (see rewrites.useRewrite).
 * @param db open database
 * @param ownerId owning user
 * @param rewriteId rewrite id
 * @throws UserError 404 when the rewrite is on someone else's draft; otherwise as useRewrite
 */
export function useRewrite(db: Database, ownerId: number, rewriteId: number): void {
  assertOwnRewrite(db, ownerId, rewriteId);
  rewrites.useRewrite(db, rewriteId);
}

/**
 * Discards a pending rewrite (see rewrites.discardRewrite).
 * @param db open database
 * @param ownerId owning user
 * @param rewriteId rewrite id
 * @throws UserError 404 when the rewrite is on someone else's draft; otherwise as discardRewrite
 */
export function discardRewrite(db: Database, ownerId: number, rewriteId: number): void {
  assertOwnRewrite(db, ownerId, rewriteId);
  rewrites.discardRewrite(db, rewriteId);
}

/**
 * Try again: discards the owner's pending rewrite and starts a new one of the same run, from the same finding, with
 * the given instruction (see rewrites.retryRewrite).
 * @param db open database
 * @param env environment variables
 * @param ownerId owning user
 * @param rewriteId the rewrite to replace
 * @param instruction what to change this time
 * @throws UserError 404 when the rewrite is on someone else's draft; otherwise as retryRewrite
 */
export function retryRewrite(db: Database, env: Env, ownerId: number, rewriteId: number, instruction: string): Promise<{ rewriteId: number; generationId: number }> {
  assertOwnRewrite(db, ownerId, rewriteId);
  return rewrites.retryRewrite(db, env, rewriteId, instruction);
}

/**
 * One step of the owner's draft, its text rendered, for the history's View.
 * @param db open database
 * @param ownerId owning user
 * @param draftId draft id
 * @param stepId step id
 * @returns the step id and its html, or null when the draft has no such step
 * @throws UserError 404 unless the draft is the owner's
 */
export function stepView(db: Database, ownerId: number, draftId: number, stepId: number): { id: number; html: string } | null {
  assertOwnDraft(db, ownerId, draftId);
  const step = steps.list(db, draftId).find((s) => s.id === stepId);
  return step ? { id: step.id, html: renderMarkdown(step.text) } : null;
}

/**
 * The open rework of the owner's chapter, or null.
 * @param db open database
 * @param ownerId owning user
 * @param chapterId chapter id
 * @throws UserError 404 unless the chapter is the owner's
 */
export function reworkOf(db: Database, ownerId: number, chapterId: number): { draftId: number } | null {
  assertOwnChapter(db, ownerId, chapterId);
  const open = rework.reworkOf(db, chapterId);
  return open ? { draftId: open.draftId } : null;
}

/**
 * Opens a rework of the owner's chapter, or returns the open one (see rework.openRework).
 * @param db open database
 * @param ownerId owning user
 * @param chapterId chapter id
 * @throws UserError 404 unless the chapter is the owner's (and not in the trash)
 */
export function openRework(db: Database, ownerId: number, chapterId: number): { draftId: number } {
  assertOwnChapter(db, ownerId, chapterId);
  return rework.openRework(db, chapterId);
}

/**
 * Saves the owner's rework into its chapter (see rework.saveRework).
 * @param db open database
 * @param ownerId owning user
 * @param draftId the rework's draft id
 * @param overwrite save even though the chapter changed since the rework started
 * @returns the chapter id and its position
 * @throws UserError 404 unless the draft is the owner's; otherwise as saveRework
 */
export function saveRework(db: Database, ownerId: number, draftId: number, overwrite: boolean): { chapterId: number; position: number } {
  assertOwnDraft(db, ownerId, draftId);
  const { chapterId } = rework.saveRework(db, draftId, { overwrite });
  return { chapterId, position: chapters.get(db, chapterId)!.position };
}

/**
 * Discards the owner's open rework (see rework.discardRework).
 * @param db open database
 * @param ownerId owning user
 * @param draftId the rework's draft id
 * @throws UserError 404 unless the draft is the owner's; otherwise as discardRework
 */
export function discardRework(db: Database, ownerId: number, draftId: number): { chapterId: number } {
  assertOwnDraft(db, ownerId, draftId);
  return rework.discardRework(db, draftId);
}

/**
 * Accepts the owner's draft as the story's next chapter with its stored text (the workbench's accept).
 * @param db open database
 * @param ownerId owning user
 * @param draftId draft id
 * @returns the new chapter's id and position, and the story id
 * @throws UserError 404 unless the draft is the owner's; otherwise as accept
 */
export function accept(db: Database, ownerId: number, draftId: number): { chapterId: number; position: number; storyId: number } {
  assertOwnDraft(db, ownerId, draftId);
  const storyId = storyOfDraft(db, draftId)!;
  return { ...workbench.accept(db, draftId, undefined), storyId };
}

import type { Database } from 'bun:sqlite';
import { parseBanned } from '#lib/text/banned';
import { ACCEPTED_TEXT, BUSY_TEXT, NO_TEMPLATE_TEXT, REWORK_THREAD_TEXT, REWRITE_PENDING_TEXT, STALE_TEXT_TEXT, UserError, refuseBusy, toUserError } from '../errors';
import { renderMarkdown } from '../markdown';
import { stories, type StoryRow } from '../stories/repo';
import { beatsOf, outline } from '../plan/outline';
import { cast as castRepo, castInputFor, threadPov, type ThreadPov } from '../cast/repo';
import { chapterNumber, chapters, type ChapterRow } from '../storyline/repo';
import { checkedTexts, findings, isOutdatedIn, refuseArchived, settleFixed } from '../review/checks';
import { pendingRewrite } from '../review/pending';
import { pendingSuggestions } from '../notes/runs';
import { steps, tokenOf } from '../review/steps';
import { acceptDraft, currentText, drafts, type DraftRow } from './drafts';
import { latestGenerationFor, type GenerationRow, type GenerationStatus } from './generations';
import { startRun } from './runs';
import { contextFor, meterFor, threads, type ThreadRow } from './threads';
import { chapterShares } from './window';
import { storyTitleLine } from './context';

type Env = Record<string, string | undefined>;

/** A generation as the page needs it: live is true while it is pending or streaming. */
export type GenInfo = { id: number; status: GenerationStatus; error: string | null; live: boolean };

/** Everything the story workbench page shows, loaded in one go. */
export type WorkbenchState = {
  story: StoryRow & { notesPending: number };
  chapterNumber: number;
  thread: { id: number; question: string; guide: string; pov: ThreadPov };
  answer: { id: number; content: string; html: string; reasoning: string; reasoningTokens: number | null; generation: GenInfo | null } | null;
  draft: {
    id: number;
    version: number;
    versions: { id: number; version: number }[];
    text: string;
    html: string;
    edited: boolean;
    reasoning: string;
    reasoningTokens: number | null;
    generation: GenInfo | null;
    /** The guide this version was generated from ("guide used"; differs from thread.guide when the guide changed since). */
    guideSnapshot: string;
    /** The model that wrote it, once finished. */
    model: string | null;
    /** checked: the latest editor check of it finished with outcome ok; open: open findings that are not outdated (see isOutdated). */
    review: { checked: boolean; open: number };
    /** The base token of its latest step ("<id>.<rev>"; null while it has none): sent with its hand edits and Accept's text. */
    base: string | null;
    /**
     * Set when the writer finished and left no text: limit is the output limit it used up (on thinking), or null when
     * it simply returned nothing.
     */
    empty: { limit: number | null } | null;
    /** The story's banned phrases (parsed): the card counts and marks them in the text. */
    banned: string[];
  } | null;
  /** The storyline; rework: the chapter has an open rework. */
  chapters: { id: number; position: number; title: string; latest: boolean; rework: boolean }[];
  meter: { estimate: number; limit: number | null; level: 'ok' | 'warn' | 'over' | 'none' };
  templateLacksGuide: boolean;
  /** What a Generate request carries now: the title, the premise, storyline chapters, notes, cast and point of view. */
  sent: {
    title: boolean;
    premise: boolean;
    chapters: number;
    notes: boolean;
    cast: boolean;
    povName: string | null;
    /** Set when older chapters go as summaries: how many chapters are older than the window, and how many of those have no summary (and go in full). */
    summaries: { older: number; missing: number } | null;
    /** How many banned phrases the story has (0: none are sent). */
    banned: number;
  };
  /** The plan as the Workspace shows it: the first planned chapter (null with none), and the card this thread used in its guide. */
  plan: { next: { id: number; number: number; title: string } | null; using: number | null };
};

/** Loads a thread, or refuses with a 404. */
function threadOf(db: Database, threadId: number): ThreadRow {
  const thread = threads.get(db, threadId);
  if (!thread) throw new UserError('Thread not found', 404);
  return thread;
}

/** Loads a draft, or refuses with a 404. */
function draftOf(db: Database, draftId: number): DraftRow {
  const d = drafts.get(db, draftId);
  if (!d) throw new UserError('Draft not found', 404);
  return d;
}

/** Refuses with a 409 when the thread is a rework: it has no brainstorm, guide or draft versions to choose. */
export function refuseRework(thread: ThreadRow): void {
  if (thread.kind === 'rework') throw new UserError(REWORK_THREAD_TEXT, 409);
}

/** Refuses with a 409 when the thread's draft was already accepted. */
export function assertOpen(thread: ThreadRow): void {
  if (thread.archived_at !== null) throw new UserError(ACCEPTED_TEXT, 409);
}

/** Refuses with a 409 while a writer rewrite of the draft awaits a decision. */
function refusePendingRewrite(db: Database, d: DraftRow): void {
  if (pendingRewrite(db, d.id)) throw new UserError(REWRITE_PENDING_TEXT, 409);
}

/**
 * Refuses with a 409 when the draft may not change: its thread was accepted (or, for a rework, saved), a rewrite awaits
 * a decision, or it is being written into.
 */
function assertDraftUnlocked(db: Database, d: DraftRow): void {
  const thread = threads.get(db, d.thread_id)!;
  refuseArchived(thread);
  refusePendingRewrite(db, d);
  refuseBusy(db, thread.id);
}

/** Whether a generation is pending or streaming. */
const isLive = (g: GenerationRow | null): g is GenerationRow => g !== null && (g.status === 'pending' || g.status === 'streaming');

/**
 * The page's view of a generation row, or null.
 * @param g the generation row, or null
 */
export const genInfo = (g: GenerationRow | null): GenInfo | null => (g ? { id: g.id, status: g.status, error: g.error, live: isLive(g) } : null);

/**
 * Rethrows an engine error as the user error it maps to; unexpected errors are rethrown unchanged.
 * @param e anything thrown
 */
function rethrow(e: unknown): never {
  throw toUserError(e) ?? e;
}

/**
 * Saves the brainstorm question box (autosave).
 * @param db open database
 * @param threadId thread id
 * @param question the box's text, as typed
 * @throws UserError 404 when the thread does not exist, 409 when it was accepted
 */
export function setQuestion(db: Database, threadId: number, question: string): void {
  const thread = threadOf(db, threadId);
  refuseRework(thread);
  assertOpen(thread);
  threads.setQuestion(db, thread.id, question);
}

/**
 * Saves the guide box (autosave).
 * @param db open database
 * @param threadId thread id
 * @param guide the guide text
 * @throws UserError 404 when the thread does not exist, 409 when it was accepted
 */
export function setGuide(db: Database, threadId: number, guide: string): void {
  const thread = threadOf(db, threadId);
  refuseRework(thread);
  assertOpen(thread);
  drafts.setGuide(db, thread.id, guide);
}

/**
 * Sets the active thread's point of view: follow the story, the narrator, or one of the story's cast members.
 * @param db open database
 * @param ownerId owning user
 * @param threadId thread id
 * @param choice 'story' to follow the story, 'narrator', or a cast member's id
 * @throws UserError 404 when the thread does not exist or is not the owner's, 409 when it was accepted or is a rework,
 *   400 when the character is not in the story's cast
 */
export function setPov(db: Database, ownerId: number, threadId: number, choice: 'story' | 'narrator' | number): void {
  const thread = threadOf(db, threadId);
  if (!stories.get(db, ownerId, thread.story_id)) throw new UserError('Thread not found', 404);
  assertOpen(thread);
  if (thread.kind === 'rework') throw new UserError("A rework keeps its chapter's point of view.", 409);
  if (typeof choice === 'number') {
    if (!castRepo.list(db, thread.story_id).some((m) => m.characterId === choice)) throw new UserError("That character is not in this story's cast.", 400);
    db.query("UPDATE threads SET pov_mode = 'character', pov_character_id = ? WHERE id = ?").run(choice, thread.id);
    return;
  }
  db.query('UPDATE threads SET pov_mode = ?, pov_character_id = NULL WHERE id = ?').run(choice, thread.id);
}

/**
 * Refuses with a 409 (STALE_TEXT_TEXT) a whole text that would change the draft but was based on a step that is no
 * longer its latest: another tab (or the review screen) changed the text since the page loaded it. A text equal to the
 * current one changes nothing and is never refused. base undefined skips the check (engine callers); null means the
 * client sent none, and is refused like a stale one.
 * @param db open database
 * @param d the draft
 * @param text the whole text about to be written
 * @param base the base token of the latest step the page knew ("<id>.<rev>", steps.tokenOf; "0" when it knew none),
 *   null when none was sent
 */
function refuseStale(db: Database, d: DraftRow, text: string, base: string | null | undefined): void {
  if (base === undefined || text === currentText(d)) return;
  if (base === null || base !== (steps.token(db, d.id) ?? '0')) throw new UserError(STALE_TEXT_TEXT, 409);
}

/**
 * Saves a hand edit of a draft (autosave). The box sends the base token it knows and gets back the token after the
 * save, which it sends with its next save: consecutive saves of one box (coalesced into its own step, which bumps the
 * step's rev, or a step added after it) are never "changed elsewhere", while another box still holding an older token
 * of the same step is.
 * @param db open database
 * @param draftId draft id
 * @param text the edited text
 * @param base the base token the box knows ("<id>.<rev>"; "0": no step yet); null: none sent (refused); undefined: no check
 * @returns the base token of the draft's latest step after the save
 * @throws UserError 404 when the draft does not exist, 409 when its thread was accepted or is generating, a rewrite
 *   is pending, or the text changed elsewhere since base
 */
export function saveDraftEdit(db: Database, draftId: number, text: string, base?: string | null): { base: string } {
  const d = draftOf(db, draftId);
  assertDraftUnlocked(db, d);
  refuseStale(db, d, text, base);
  return { base: tokenOf(steps.record(db, d.id, 'edit', text, { coalesce: true })) };
}

/**
 * Ask: one answer to the current question. Stores the question as sent (user message) and an empty answer (assistant
 * message) and starts streaming into it; earlier messages stay in the database but are never sent again. The question
 * box's text is saved even when the Ask is refused (except on an accepted thread).
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param threadId thread id
 * @param question the question box's current text; undefined uses the saved question
 * @returns the answer message id and the generation id
 * @throws UserError 404 (no thread), 409 (accepted or busy), 400 (empty question, character not configured, key unresolved);
 *   in hosted mode on the free trial also its refusals (used, running, spent, today's budget, too long)
 */
export function ask(db: Database, env: Env, threadId: number, question: string | undefined): { answerId: number; generationId: number } {
  const thread = threadOf(db, threadId);
  refuseRework(thread);
  assertOpen(thread);
  const text = question ?? thread.question;
  try {
    const { id, generationId } = startRun(db, () => {
      const sent = text.trim();
      if (!sent) throw new UserError('Write a question first.', 400);
      refuseBusy(db, thread.id);
      const ctx = contextFor(db, thread.story_id, { kind: 'brainstorm', question: sent }, env);
      return {
        scope: { threadId: thread.id },
        kind: 'brainstorm',
        conn: ctx.conn,
        request: ctx.request,
        // the Workspace shows the budget; a brainstorm is not refused for its length
        overContext: 'allow',
        trial: ctx.trial,
        insert: () => {
          threads.setQuestion(db, thread.id, text);
          threads.addMessage(db, thread.id, 'user', sent);
          return threads.addMessage(db, thread.id, 'assistant', '');
        },
      };
    });
    return { answerId: id, generationId };
  } catch (e) {
    const refused = toUserError(e);
    if (!refused) throw e;
    // Keeps the box's text even when the Ask is refused.
    threads.setQuestion(db, thread.id, text);
    throw refused;
  }
}

/**
 * Use as guide: the latest answer's Markdown, as stored (never its reasoning), becomes the guide, or is appended after
 * what the guide already holds (after a blank line). The result is saved.
 * @param db open database
 * @param threadId thread id
 * @param currentGuide the guide box's current text (so text typed since the last autosave is the base); undefined uses the saved guide
 * @returns the saved guide
 * @throws UserError 404 (no thread), 409 (accepted, or the answer is still streaming), 400 (no answer with text)
 */
export function guideFromAnswer(db: Database, threadId: number, currentGuide: string | undefined): { guide: string } {
  const thread = threadOf(db, threadId);
  refuseRework(thread);
  assertOpen(thread);
  const answer = threads.latestAnswer(db, thread.id);
  if (!answer) throw new UserError('There is no answer to copy yet.', 400);
  if (isLive(latestGenerationFor(db, 'brainstorm', answer.id))) throw new UserError(BUSY_TEXT, 409);
  if (answer.content.trim() === '') throw new UserError('There is no answer to copy yet.', 400);
  const current = currentGuide ?? thread.guide;
  const gap = current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
  const guide = current.trim() === '' ? answer.content : current + gap + answer.content;
  drafts.setGuide(db, thread.id, guide);
  return { guide };
}

/**
 * Sets the planned chapter a thread writes, so Accept can mark it written and the next thread can follow the next card.
 * Refuses a rework or an accepted thread, a card of another story, and a card that is no longer planned.
 * @param db open database
 * @param threadId thread id
 * @param planChapterId planned card id
 * @throws UserError 404 (unknown thread or card), 409 (a rework, an accepted thread, or a card already written)
 */
export function setPlanChapter(db: Database, threadId: number, planChapterId: number): void {
  const thread = threadOf(db, threadId);
  refuseRework(thread);
  assertOpen(thread);
  const card = db.query('SELECT id, story_id FROM plan_chapters WHERE id = ?').get(planChapterId) as { id: number; story_id: number } | null;
  if (!card || card.story_id !== thread.story_id) throw new UserError('Planned chapter not found', 404);
  if (!outline.planned(db, thread.story_id).some((c) => c.id === planChapterId)) throw new UserError('This planned chapter is already written.', 409);
  db.query('UPDATE threads SET plan_chapter_id = ? WHERE id = ?').run(planChapterId, threadId);
}

/**
 * Use in guide: adds a planned chapter's title and beats to the thread's guide and marks the thread as writing it.
 * @param db open database
 * @param threadId thread id
 * @param planChapterId planned card id
 * @param currentGuide the guide as the page has it, if it has unsaved text; the saved guide otherwise
 * @returns the guide after the addition
 * @throws UserError 404 (unknown thread or card), 409 (a rework, an accepted thread, or a card already written), 400
 *   (a card with no title or beats)
 */
export function draftFromPlanCard(db: Database, threadId: number, planChapterId: number, currentGuide?: string): { guide: string } {
  const thread = threadOf(db, threadId);
  refuseRework(thread);
  assertOpen(thread);
  const card = db.query('SELECT title, beats, story_id FROM plan_chapters WHERE id = ?').get(planChapterId) as { title: string; beats: string; story_id: number } | null;
  if (!card || card.story_id !== thread.story_id) throw new UserError('Planned chapter not found', 404);
  const text = [card.title.trim(), ...beatsOf(card.beats).map((b) => `- ${b}`)].filter((line) => line !== '').join('\n');
  if (text === '') throw new UserError('This planned chapter has no title or beats yet.', 400);
  const current = currentGuide ?? thread.guide;
  const gap = current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
  const guide = current.trim() === '' ? text : current + gap + text;
  db.transaction(() => {
    setPlanChapter(db, thread.id, planChapterId);
    drafts.setGuide(db, thread.id, guide);
  })();
  return { guide };
}

/**
 * Use as draft: the latest brainstorm answer becomes the next draft version, as it is (for an answer that came out as
 * the chapter itself). Nothing is sent to a model; earlier versions stay, and the new one is the selected draft.
 * @param db open database
 * @param threadId thread id
 * @returns the new draft's id
 * @throws UserError 404 (no thread), 409 (a rework, accepted, the answer is still streaming, or the thread is busy),
 *   400 (no answer with text)
 */
export function draftFromAnswer(db: Database, threadId: number): { draftId: number } {
  const thread = threadOf(db, threadId);
  refuseRework(thread);
  assertOpen(thread);
  const answer = threads.latestAnswer(db, thread.id);
  if (!answer) throw new UserError('There is no answer to copy yet.', 400);
  if (isLive(latestGenerationFor(db, 'brainstorm', answer.id))) throw new UserError(BUSY_TEXT, 409);
  if (answer.content.trim() === '') throw new UserError('There is no answer to copy yet.', 400);
  refuseBusy(db, thread.id);
  return { draftId: drafts.createWithText(db, thread.id, thread.guide, answer.content, answer.model).id };
}

/**
 * A text that came from somewhere else (a plan ask the writer answered with prose) becomes the next draft version of a
 * thread, as it is. Nothing is sent to a model; earlier versions stay, and the new one is the selected draft.
 * @param db open database
 * @param threadId thread id
 * @param text the text to keep
 * @param model the model that wrote it, when known
 * @returns the new draft's id
 * @throws UserError 404 (no thread), 409 (a rework, accepted, or the thread is busy), 400 (no text)
 */
export function draftFromText(db: Database, threadId: number, text: string, model: string | null): { draftId: number } {
  const thread = threadOf(db, threadId);
  refuseRework(thread);
  assertOpen(thread);
  if (text.trim() === '') throw new UserError('There is no text to keep.', 400);
  refuseBusy(db, thread.id);
  return { draftId: drafts.createWithText(db, thread.id, thread.guide, text, model).id };
}

/**
 * Generate (and Regenerate): saves the guide, adds the next draft version and starts streaming into it.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param threadId thread id
 * @param guide the guide box's current text; undefined uses the saved guide
 * @returns the new draft id and the generation id
 * @throws UserError 404 (no thread), 409 (accepted or busy), 400 (empty generate instruction, with a link to the
 *   story settings; character not configured; key unresolved); in hosted mode on the free trial also its refusals
 *   (used, running, spent, today's budget, too long)
 */
export function generate(db: Database, env: Env, threadId: number, guide: string | undefined): { draftId: number; generationId: number } {
  const thread = threadOf(db, threadId);
  refuseRework(thread);
  assertOpen(thread);
  const story = stories.byId(db, thread.story_id)!;
  if (story.generate_template.trim() === '') {
    throw new UserError(NO_TEMPLATE_TEXT, 400, { link: { href: `/stories/${story.id}/settings#story-template`, label: 'open story settings' } });
  }
  refuseBusy(db, thread.id);
  const text = guide ?? thread.guide;
  const { id, generationId } = startRun(db, () => {
    const ctx = contextFor(db, thread.story_id, { kind: 'generate', guide: text, template: story.generate_template }, env);
    return {
      scope: { threadId: thread.id },
      kind: 'draft',
      conn: ctx.conn,
      request: ctx.request,
      // the Workspace meter shows the budget; a draft is not refused for its length
      overContext: 'allow',
      trial: ctx.trial,
      insert: () => {
        drafts.setGuide(db, thread.id, text);
        return drafts.create(db, thread.id, text).id;
      },
    };
  });
  return { draftId: id, generationId };
}

/**
 * Makes a draft version the thread's selected one (the version shown, and sent with brainstorm questions).
 * @param db open database
 * @param threadId thread id
 * @param draftId draft id
 * @throws UserError 404 when the thread or draft does not exist or the draft is another thread's, 409 when accepted
 */
export function selectDraft(db: Database, threadId: number, draftId: number): void {
  const thread = threads.get(db, threadId);
  const d = drafts.get(db, draftId);
  if (!thread || !d || d.thread_id !== thread.id) throw new UserError('Draft not found', 404);
  refuseRework(thread);
  assertOpen(thread);
  drafts.select(db, thread.id, d.id);
}

/**
 * Drops a draft's hand edit so the generated text shows again, and re-derives which findings are fixed in that text
 * (checks.settleFixed, as going back does).
 * @param db open database
 * @param draftId draft id
 * @throws UserError 404 when the draft does not exist, 409 when its thread was accepted or is generating
 */
export function revertDraft(db: Database, draftId: number): void {
  const d = draftOf(db, draftId);
  assertDraftUnlocked(db, d);
  db.transaction(() => {
    settleFixed(db, d.id, steps.record(db, d.id, 'back', d.generated_text, { note: 'Reverted to generated' }));
  })();
}

/**
 * Accepts a draft as the story's next chapter (archiving its thread and opening a fresh one).
 * @param db open database
 * @param draftId draft id
 * @param text the draft box's current text, saved as the hand edit when it differs; undefined keeps the stored text
 * @param base with text: the base token the box knows ("0": no step yet; null: none sent, refused when the text differs);
 *   undefined skips the check
 * @returns the new chapter's id and position
 * @throws UserError 404 when the draft does not exist, 409 when it cannot be accepted (the reason is the message, also
 *   while a rewrite awaits a decision or the text changed elsewhere since base; the text is then not saved)
 */
export function accept(db: Database, draftId: number, text: string | undefined, base?: string | null): { chapterId: number; position: number } {
  const d = draftOf(db, draftId);
  refusePendingRewrite(db, d);
  if (text !== undefined) refuseStale(db, d, text, base);
  try {
    const { chapterId } = acceptDraft(db, d.id, text === undefined ? {} : { text });
    return { chapterId, position: chapters.get(db, chapterId)!.position };
  } catch (e) {
    rethrow(e);
  }
}

/**
 * Why a finished draft has no text: the output limit it used up, or null for no known reason; null when it has text
 * or its generation did not finish.
 * @param text the draft's current text
 * @param usageJson the draft's stored usage (JSON) or null
 * @param gen its latest generation
 */
function emptyOf(text: string, usageJson: string | null, gen: { status: string; request_json: string } | null): { limit: number | null } | null {
  if (text.trim() !== '' || !gen || gen.status !== 'done') return null;
  try {
    const usage = usageJson ? (JSON.parse(usageJson) as { completionTokens?: unknown } | null) : null;
    const max = (JSON.parse(gen.request_json) as { max_tokens?: unknown }).max_tokens;
    const used = typeof usage?.completionTokens === 'number' ? usage.completionTokens : null;
    return { limit: typeof max === 'number' && used !== null && used >= max ? max : null };
  } catch {
    return { limit: null };
  }
}

/**
 * The reasoning tokens the provider reported in a row's usage_json, or null when it reported none.
 * @param usageJson the stored usage (JSON) or null
 */
function reasoningTokensOf(usageJson: string | null): number | null {
  if (!usageJson) return null;
  try {
    const usage = JSON.parse(usageJson) as { reasoningTokens?: unknown } | null;
    return typeof usage?.reasoningTokens === 'number' ? usage.reasoningTokens : null;
  } catch {
    return null;
  }
}

/**
 * The chapter the story was last moved forward by: the most recently accepted (generated) chapter, which is the one
 * with the highest id, wherever it now sits in the order; with none, the last chapter in the list.
 * @param list the story's chapters in storyline order
 */
export function latestAcceptedId(list: ChapterRow[]): number | undefined {
  let latest: ChapterRow | undefined;
  for (const c of list) if (c.origin === 'generated' && (!latest || c.id > latest.id)) latest = c;
  return (latest ?? list[list.length - 1])?.id;
}

/**
 * Whether a generate instruction leaves out the guide (a blank one does not count: Generate refuses it).
 * @param template the story's generate instruction
 */
export function lacksGuide(template: string): boolean {
  return template.trim() !== '' && !template.includes('{guide}');
}

/**
 * How full the context is: none without a known limit, ok below 70 %, warn from 70 %, over from 85 %.
 * @param estimate estimated prompt tokens
 * @param limit the model's context length, or null when unknown
 */
export function meterLevel(estimate: number, limit: number | null): WorkbenchState['meter']['level'] {
  if (limit === null || limit <= 0) return 'none';
  const ratio = estimate / limit;
  if (ratio >= 0.85) return 'over';
  if (ratio >= 0.7) return 'warn';
  return 'ok';
}

/**
 * The draft's review summary for the workbench: whether its latest check finished with outcome ok (a running, failed or
 * unreadable newest check is not "checked"), and how many findings are open and not outdated.
 * @param db open database
 * @param draftId draft id
 * @param text the draft's current text
 */
function reviewSummary(db: Database, draftId: number, text: string): { checked: boolean; open: number } {
  const latest = db.query('SELECT outcome FROM checks WHERE draft_id = ? ORDER BY id DESC LIMIT 1').get(draftId) as { outcome: string | null } | null;
  const checked = latest?.outcome === 'ok';
  const read = checkedTexts(db, draftId);
  const open = findings.list(db, draftId).filter((f) => f.state === 'open' && !isOutdatedIn(text, f, read)).length;
  return { checked, open };
}

/**
 * Loads everything the workbench page shows: the story, the active thread's question, guide, latest
 * answer and selected draft (with their generations), the storyline and the context meter.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @returns the state, or null when the story does not exist or belongs to someone else
 */
export function workbenchState(db: Database, ownerId: number, storyId: number): WorkbenchState | null {
  const story = stories.get(db, ownerId, storyId);
  if (!story) return null;
  const thread = threads.active(db, story.id);
  const m = threads.latestAnswer(db, thread.id);
  const answer: WorkbenchState['answer'] = m
    ? {
        id: m.id,
        content: m.content,
        html: renderMarkdown(m.content),
        reasoning: m.reasoning,
        reasoningTokens: reasoningTokensOf(m.usage_json),
        generation: genInfo(latestGenerationFor(db, 'brainstorm', m.id)),
      }
    : null;
  const banned = parseBanned(story.banned_phrases);
  const d = thread.selected_draft_id === null ? null : drafts.get(db, thread.selected_draft_id);
  const draftText = d ? (d.edited_text ?? d.generated_text) : '';
  const draft: WorkbenchState['draft'] = d
    ? {
        id: d.id,
        version: d.version,
        versions: drafts.list(db, thread.id).map((v) => ({ id: v.id, version: v.version })),
        text: draftText,
        html: renderMarkdown(draftText),
        edited: d.edited_text !== null,
        reasoning: d.reasoning,
        reasoningTokens: reasoningTokensOf(d.usage_json),
        generation: genInfo(latestGenerationFor(db, 'draft', d.id)),
        guideSnapshot: d.guide_snapshot,
        model: d.model,
        review: reviewSummary(db, d.id, draftText),
        base: steps.token(db, d.id),
        // only what the writer left empty: a draft the author emptied by hand is their own doing
        empty: d.edited_text === null ? emptyOf(d.generated_text, d.usage_json, latestGenerationFor(db, 'draft', d.id)) : null,
        banned,
      }
    : null;
  const list = chapters.list(db, story.id);
  const latest = latestAcceptedId(list);
  const reworking = new Set(threads.reworkingChapterIds(db, story.id));
  const pov = threadPov(db, thread);
  const input = castInputFor(db, story.id, pov.effectiveId);
  const b = meterFor(db, story.id);
  const nextPlanned = outline.planned(db, story.id)[0] ?? null;
  const shares = chapterShares(list, { on: story.summarize_older === 1, full: story.full_chapters });
  const olderShares = shares.filter((share) => share !== 'full');
  return {
    story: { ...story, notesPending: pendingSuggestions(db, story.id).length },
    chapterNumber: chapterNumber(db, story.id),
    thread: { id: thread.id, question: thread.question, guide: thread.guide, pov },
    answer,
    draft,
    chapters: list.map((c) => ({ id: c.id, position: c.position, title: c.title, latest: c.id === latest, rework: reworking.has(c.id) })),
    meter: { estimate: b.estimate, limit: b.limit, level: meterLevel(b.estimate, b.limit) },
    templateLacksGuide: lacksGuide(story.generate_template),
    sent: { title: storyTitleLine(story.title) !== '', premise: story.premise.trim() !== '', chapters: list.length, notes: story.notes.trim() !== '', cast: input.members.length > 0, povName: input.povName, summaries: olderShares.length > 0 ? { older: olderShares.length, missing: olderShares.filter((share) => share === 'full-missing').length } : null, banned: banned.length },
    plan: { next: nextPlanned ? { id: nextPlanned.id, number: list.length + 1, title: nextPlanned.title } : null, using: thread.plan_chapter_id },
  };
}

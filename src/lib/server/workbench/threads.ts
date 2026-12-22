import type { Database } from 'bun:sqlite';
import { parseBanned } from '#lib/text/banned';
import type { ChatMessage, Conn } from '../llm/client';
import { resolveModel, writerSettings, type Purpose } from '../models/settings';
import { modelRequest, type ModelRequest } from '../models/request';
import { emptyStoryRefusal, tooLongRefusal, trialEstimate, trialTicket, wrapTrial, type TrialTicket } from '../policy/trial';
import { castInputFor, threadPov } from '../cast/repo';
import { checkRoom } from '../policy/limits';
import { stories } from '../stories/repo';
import { chapterNumber, chapters, type ChapterRow } from '../storyline/repo';
import { beatsOf, outline } from '../plan/outline';
import { budget, buildMessages, estimateTokens, type ContextInput } from './context';

export type ThreadRow = {
  id: number;
  story_id: number;
  /** 'next' is the story's one planning thread; 'rework' belongs to one chapter. */
  kind: 'next' | 'rework';
  guide: string;
  /** The brainstorm question box: kept as typed, autosaved, and sent with every Ask. */
  question: string;
  /** The point of view a request for this thread is written from: its own, or the story's while it follows. */
  pov_mode: 'story' | 'narrator' | 'character';
  pov_character_id: number | null;
  selected_draft_id: number | null;
  chapter_id: number | null;
  /** The planned chapter this thread writes, when it was started from the plan. */
  plan_chapter_id: number | null;
  archived_at: string | null;
};
export type MessageRow = {
  id: number;
  thread_id: number;
  role: 'user' | 'assistant';
  content: string;
  reasoning: string;
  model: string | null;
  usage_json: string | null;
};

const THREAD_COLS = 'id, story_id, kind, guide, question, selected_draft_id, chapter_id, plan_chapter_id, archived_at, pov_mode, pov_character_id';
const MESSAGE_COLS = 'id, thread_id, role, content, reasoning, model, usage_json';

/** Brainstorm, generate and plan actions as callers state them; the draft and chapter number are loaded here unless given. */
export type ActionRequest =
  | { kind: 'brainstorm'; question: string; draft?: string | null; chapterNumber?: number }
  | { kind: 'generate'; guide: string; template: string; chapterNumber?: number }
  | { kind: 'plan'; instruction: string; request: string };

/** Brainstorm thread data access. */
export const threads = {
  /**
   * The story's active (unarchived) thread of kind 'next' (rework threads are ignored).
   * @param db open database
   * @param storyId story id
   * @throws Error when the story has none
   */
  active(db: Database, storyId: number): ThreadRow {
    const row = db.query(`SELECT ${THREAD_COLS} FROM threads WHERE story_id = ? AND archived_at IS NULL AND kind = 'next'`).get(storyId) as ThreadRow | null;
    if (!row) throw new Error(`Story ${storyId} has no active thread`);
    return row;
  },

  /**
   * Fetches a thread by id.
   * @param db open database
   * @param id thread id
   */
  get(db: Database, id: number): ThreadRow | null {
    return (db.query(`SELECT ${THREAD_COLS} FROM threads WHERE id = ?`).get(id) as ThreadRow | null) ?? null;
  },

  /**
   * The ids of the story's chapters that have an open rework (an unarchived rework thread).
   * @param db open database
   * @param storyId story id
   */
  reworkingChapterIds(db: Database, storyId: number): number[] {
    const rows = db.query("SELECT chapter_id FROM threads WHERE story_id = ? AND kind = 'rework' AND archived_at IS NULL ORDER BY chapter_id").all(storyId) as { chapter_id: number }[];
    return rows.map((r) => r.chapter_id);
  },

  /**
   * The thread's messages in order.
   * @param db open database
   * @param threadId thread id
   */
  messages(db: Database, threadId: number): MessageRow[] {
    return db.query(`SELECT ${MESSAGE_COLS} FROM messages WHERE thread_id = ? ORDER BY id`).all(threadId) as MessageRow[];
  },

  /**
   * Fetches one message.
   * @param db open database
   * @param id message id
   */
  message(db: Database, id: number): MessageRow | null {
    return (db.query(`SELECT ${MESSAGE_COLS} FROM messages WHERE id = ?`).get(id) as MessageRow | null) ?? null;
  },

  /**
   * Appends a message.
   * @param db open database
   * @param threadId thread id
   * @param role who wrote it
   * @param content its text (an assistant reply starts empty and is streamed into)
   * @returns the new message id
   */
  addMessage(db: Database, threadId: number, role: 'user' | 'assistant', content: string): number {
    checkRoom(db);
    return Number(db.query('INSERT INTO messages (thread_id, role, content) VALUES (?, ?, ?)').run(threadId, role, content).lastInsertRowid);
  },

  /**
   * The thread's latest assistant message (the answer on screen), or null before the first Ask.
   * @param db open database
   * @param threadId thread id
   */
  latestAnswer(db: Database, threadId: number): MessageRow | null {
    return (db.query(`SELECT ${MESSAGE_COLS} FROM messages WHERE thread_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1`).get(threadId) as MessageRow | null) ?? null;
  },

  /**
   * Stores the text of the thread's question box.
   * @param db open database
   * @param threadId thread id
   * @param question the box's text, as typed
   */
  setQuestion(db: Database, threadId: number, question: string): void {
    db.query('UPDATE threads SET question = ? WHERE id = ?').run(question, threadId);
  },
};

/**
 * The chapters a thread's text comes after, and where that text sits. A next thread follows every chapter (its number
 * is count + 1 and it is the latest); a rework thread sees the chapters before its own, takes its chapter's position as
 * its number, and is the latest when no chapter comes after it.
 * @param db open database
 * @param thread the thread
 * @throws Error when a rework thread's chapter does not exist or is deleted
 */
export function chaptersBefore(db: Database, thread: ThreadRow): { chapters: ChapterRow[]; chapterNumber: number; isLatest: boolean } {
  const all = chapters.list(db, thread.story_id);
  if (thread.kind === 'next') return { chapters: all, chapterNumber: all.length + 1, isLatest: true };
  const own = thread.chapter_id === null ? null : chapters.get(db, thread.chapter_id);
  if (!own || own.deleted_at !== null) throw new Error(`Thread ${thread.id} has no chapter to rework`);
  return { chapters: all.filter((c) => c.position < own.position), chapterNumber: own.position, isLatest: !all.some((c) => c.position > own.position) };
}

/** The text of the thread's selected draft (a hand edit wins over the generated text), or null when none is selected. */
function currentDraft(db: Database, thread: ThreadRow): string | null {
  if (thread.selected_draft_id === null) return null;
  const d = db.query('SELECT generated_text, edited_text FROM drafts WHERE id = ?').get(thread.selected_draft_id) as { generated_text: string; edited_text: string | null } | null;
  return d ? (d.edited_text ?? d.generated_text) : null;
}

/**
 * Loads everything the story contributes to a prompt. The idea pad, reasoning text and earlier brainstorm messages are
 * never read here.
 * @param db open database
 * @param storyId story id
 * @param action what is being asked
 */
function loadInput(db: Database, storyId: number, action: ActionRequest) {
  const story = stories.byId(db, storyId);
  if (!story) throw new Error(`Story ${storyId} does not exist`);
  const settings = writerSettings.effective(db, storyId);
  const thread = threads.active(db, storyId);
  const cast = castInputFor(db, storyId, threadPov(db, thread).effectiveId);
  const number = ('chapterNumber' in action && action.chapterNumber !== undefined ? action.chapterNumber : undefined) ?? chapterNumber(db, storyId);
  const full: ContextInput['action'] =
    action.kind === 'brainstorm'
      ? { kind: 'brainstorm', question: action.question, draft: action.draft === undefined ? currentDraft(db, thread) : action.draft, chapterNumber: number }
      : action.kind === 'plan'
        ? { kind: 'plan', instruction: action.instruction, request: action.request, chapterNumber: number }
        : { kind: 'generate', guide: action.guide, template: action.template, chapterNumber: number };
  const input: ContextInput = {
    title: story.title,
    writerPrompt: settings.prompt,
    premise: story.premise,
    cast,
    notes: story.notes,
    planned: outline.planned(db, storyId).map((row) => ({ title: row.title, beats: beatsOf(row.beats) })),
    userName: story.user_name,
    brainstormInstruction: story.brainstorm_template,
    chapters: chapters.list(db, storyId).map((c) => ({ body: c.body, title: c.title, summary: c.summary })),
    older: { on: story.summarize_older === 1, full: story.full_chapters },
    banned: parseBanned(story.banned_phrases),
    action: full,
  };
  return { input, settings };
}

/**
 * The context meter's numbers for a Generate request for the active thread with its guide as saved; works even before
 * a model is chosen.
 * @param db open database
 * @param storyId story id
 */
export function meterFor(db: Database, storyId: number): ReturnType<typeof budget> {
  const thread = threads.active(db, storyId);
  const story = stories.byId(db, storyId);
  if (!story) throw new Error(`Story ${storyId} does not exist`);
  const { input, settings } = loadInput(db, storyId, { kind: 'generate', guide: thread.guide, template: story.generate_template });
  return budget(estimateTokens(buildMessages(input)), settings.context_length);
}

/**
 * Assembles the exact request for one action: the only place a story is loaded into a ContextInput.
 * @param db open database
 * @param storyId story id
 * @param action what is being asked; for a brainstorm the draft and chapter number are loaded unless given
 * @param env environment variables, for connections whose key comes from an env var
 * @returns the messages, the request (parameters and measure, see models/request.ts), connection and budget; trial is the run's ticket when it goes on the free trial
 *   (a brainstorm or a generate in hosted mode without a writer connection), else null
 * @throws NotConfiguredError when the writer has no connection or model
 * @throws UserError in hosted mode: a trial refusal, the too-long sentence, or the needs-key sentence
 * @throws LlmError when the connection's key cannot be resolved
 */
export function contextFor(
  db: Database,
  storyId: number,
  action: ActionRequest,
  env: Record<string, string | undefined> = process.env,
): { messages: ChatMessage[]; request: ModelRequest; conn: Conn; budget: ReturnType<typeof budget>; trial: TrialTicket | null } {
  const { input } = loadInput(db, storyId, action);
  const purpose: Purpose = action.kind === 'brainstorm' ? 'brainstorm' : action.kind === 'generate' ? 'chapter' : 'other';
  return writerRequest(db, storyId, input, env, purpose);
}

/**
 * Whether a story gives the writer nothing but its title: no cast, a blank premise and notes, and no chapters.
 * @param input the assembled input
 */
export function storyIsEmpty(input: ContextInput): boolean {
  return input.cast.members.length === 0 && input.premise.trim() === '' && input.notes.trim() === '' && input.chapters.length === 0;
}

/**
 * The writer's request for an assembled input: the story's effective writer connection, model and parameters. On the
 * trial the messages are wrapped (wrapTrial), a request whose trialEstimate passes the trial's input cap is refused, and
 * a ticket is made.
 * @param db open database
 * @param storyId story id
 * @param input the assembled input
 * @param env environment variables, for connections whose key comes from an env var
 * @param purpose what the request is for (only 'brainstorm' and 'chapter' can use the trial)
 * @throws UserError 413 the too-long sentence when a trial request is over the input cap; 409 the empty-story sentence
 *   when a trial request's story has nothing in it (storyIsEmpty), before anything is counted
 */
function writerRequest(db: Database, storyId: number, input: ContextInput, env: Record<string, string | undefined>, purpose: Purpose): ReturnType<typeof contextFor> {
  const { settings, conn, trial } = resolveModel('writer', db, storyId, env, purpose);
  // the one free answer is not spent on a story the writer knows nothing about
  if (trial && storyIsEmpty(input)) throw emptyStoryRefusal(storyId);
  const built = buildMessages(input);
  const messages = trial ? wrapTrial(built, trial.kind) : built;
  // the trial measures by UTF-8 bytes, which non-Latin text cannot slip under
  const size = trial ? trialEstimate(messages) : 0;
  if (trial && size > trial.policy.inputTokens) throw tooLongRefusal();
  // the brainstorm and the draft do not refuse an over-long request: the meter shows the budget instead
  const request = modelRequest(settings, messages);
  return { messages, request, conn, budget: budget(request.estimate, request.limit), trial: trial ? trialTicket(trial.policy, trial.kind, size) : null };
}

/**
 * Assembles the writer's request for a partial rewrite of a thread's draft: the system message and the chapters the
 * thread's text comes after (chaptersBefore), then REWRITE_TEMPLATE filled with the chapter number, the marked text and
 * the instruction (a blank one is sent as the default).
 * @param db open database
 * @param thread the draft's thread (next or rework)
 * @param marked the draft's current text with the run between the marker lines (markRun)
 * @param instruction what to change, as typed
 * @param env environment variables, for connections whose key comes from an env var
 * @throws NotConfiguredError when the writer has no connection or model
 * @throws UserError 400 the needs-key sentence, in hosted mode when the account has no connection at all (a rewrite is
 *   never on the trial)
 * @throws LlmError when the connection's key cannot be resolved
 */
export function rewriteContextFor(
  db: Database,
  thread: ThreadRow,
  marked: string,
  instruction: string,
  env: Record<string, string | undefined> = process.env,
): ReturnType<typeof contextFor> {
  const story = stories.byId(db, thread.story_id);
  if (!story) throw new Error(`Story ${thread.story_id} does not exist`);
  const settings = writerSettings.effective(db, thread.story_id);
  const cast = castInputFor(db, thread.story_id, threadPov(db, thread).effectiveId);
  const before = chaptersBefore(db, thread);
  const input: ContextInput = {
    title: story.title,
    writerPrompt: settings.prompt,
    premise: story.premise,
    cast,
    notes: story.notes,
    planned: [],
    userName: story.user_name,
    brainstormInstruction: story.brainstorm_template,
    // the text being rewritten is the thread's draft, never one of these: the window counts back from the chapter before it
    chapters: before.chapters.map((c) => ({ body: c.body, title: c.title, summary: c.summary })),
    older: { on: story.summarize_older === 1, full: story.full_chapters },
    banned: parseBanned(story.banned_phrases),
    action: { kind: 'rewrite', marked, instruction, chapterNumber: before.chapterNumber },
  };
  return writerRequest(db, thread.story_id, input, env, 'other');
}


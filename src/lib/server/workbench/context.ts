import { castBlock, charName, fillCastText, povBlock, type CastInput } from '../cast/block';
import type { ChatMessage } from '../llm/client';
import { chapterShares, type OlderChapters } from './window';
import { bannedInstruction } from '#lib/text/banned';

/** Everything the workbench knows when it assembles a prompt for one generation. */
export type ContextInput = {
  /** The story's title: sent as one line after the writer prompt (storyTitleLine), unless blank or untitled. */
  title: string;
  /** The story's effective writer prompt. */
  writerPrompt: string;
  /** What this story is: sent after the writer prompt and before the cast when not blank. */
  premise: string;
  cast: CastInput;
  notes: string;
  /** Chosen ahead of time; only a brainstorm or a plan request sends them. n counts on from the written chapters. */
  planned: { title: string; beats: string[] }[];
  /** What {{user}} stands for (the story's "Your name" setting). */
  userName: string;
  /** Sent as a system message just before the question of a brainstorm request; blank means not sent. */
  brainstormInstruction: string;
  /**
   * Storyline chapters in order; each becomes an assistant message, unless the story sends older chapters as summaries
   * (older) and this one goes as its summary. title and summary matter only then.
   */
  chapters: { body: string; title?: string; summary?: string }[];
  /** The story's choice about older chapters (see window.ts); absent or off: every chapter in full, as it always was. */
  older?: OlderChapters;
  /**
   * The story's banned phrases (parsed). A draft request and a partial rewrite carry them as a system message just
   * before the final user message; a brainstorm and a plan ask never do. Absent or empty: nothing is sent.
   */
  banned?: string[];
  /** A brainstorm sends only the current question: earlier questions and answers are never part of a request. */
  action:
    | { kind: 'brainstorm'; question: string; draft: string | null; chapterNumber: number }
    | { kind: 'generate'; guide: string; chapterNumber: number; template: string }
    | { kind: 'rewrite'; marked: string; instruction: string; chapterNumber: number }
    | { kind: 'plan'; instruction: string; request: string; chapterNumber: number };
};

/** The writer's partial-rewrite request (fixed, not editable): {n} the chapter number, {marked} its text with the run between the marker lines, {instruction} what to change. */
export const REWRITE_TEMPLATE =
  'Below is the current text of Chapter {n}. The part between the lines <<<REWRITE and REWRITE>>> is to be rewritten; everything else stays exactly as it is.\n\n{marked}\n\nWhat to change: {instruction}\n\nReply with only the new text for the marked part: no markers, no heading, no comments. Keep the voice and tense of the chapter and make it join cleanly with what comes before and after.';

/** Closes a plan ask: the last thing the model reads before it answers. */
export const PLAN_REMINDER = 'Reply with the JSON object only. Do not write a chapter, a scene or any prose outside the JSON.';

/** Sent in place of a blank rewrite instruction. */
const REWRITE_DEFAULT_INSTRUCTION = 'Rewrite this part so it reads better, changing no facts.';

/** Rough token-count thresholds: `estimate` is compared against `limit` (null when the model's context length is unknown). */
export type Budget = { estimate: number; limit: number | null; warn: boolean };

/** Fraction of the context length at which the budget starts warning. */
const WARN_RATIO = 0.85;

/**
 * Replaces {{char}} / <BOT> and {{user}} / <USER> (case-insensitive) in one pass, so substituted names are never re-expanded.
 * @param text prompt text that may hold placeholders
 * @param char the character's name
 * @param user the author's name
 */
export function fillNames(text: string, char: string, user: string): string {
  return text.replace(/\{\{(char|user)\}\}|<(bot|user)>/gi, (_m, a?: string, b?: string) => ((a ?? b)!.toLowerCase() === 'user' ? user : char));
}

/** Heads the summaries of older chapters in the system message. */
export const SUMMARIES_HEADING = '## Earlier chapters, summarised';

/** A chapter title that only repeats its number ("Chapter 3"): printed as no title. */
const NUMBER_ONLY = /^chapter\s+\d+$/i;

/**
 * "Chapter n: title", or "Chapter n" when the title is blank or only repeats the number.
 * @param n the chapter's number
 * @param title its title, already filled
 */
function chapterLabel(n: number, title: string): string {
  const t = title.trim();
  return t === '' || NUMBER_ONLY.test(t) ? `Chapter ${n}` : `Chapter ${n}: ${t}`;
}

/** Titles that mean the story has none yet. */
const UNTITLED = /^untitled( story)?$/i;

/**
 * The line that tells the writer the story's title, or '' when the title is blank or still an untitled default.
 * @param title the story's title as stored
 */
export function storyTitleLine(title: string): string {
  const t = title.trim();
  return t === '' || UNTITLED.test(t) ? '' : `Story title: ${t}`;
}

/**
 * Builds the exact message list sent to the model, per spec section 8.
 * Deterministic and free of I/O: the same input always yields the same messages.
 * @param input the story state and the requested action
 * @returns the ordered chat messages (system first, final user message last)
 */
export function buildMessages(input: ContextInput): ChatMessage[] {
  const messages: ChatMessage[] = [];
  const fill = (t: string) => fillNames(t, charName(input.cast), input.userName);

  const parts: string[] = [];
  const prompt = fill(input.writerPrompt).trim();
  if (prompt) parts.push(prompt);
  const title = storyTitleLine(input.title);
  if (title) parts.push(title);
  const premise = fill(input.premise).trim();
  if (premise) parts.push('## What this story is\n' + premise);
  const cast = castBlock(fillCastText(input.cast, fill)).trim();
  if (cast) parts.push(cast);
  const pov = povBlock(input.cast).trim();
  if (pov) parts.push(pov);
  const notes = fill(input.notes).trim();
  if (notes) parts.push('## Story notes\n' + notes);
  if ((input.action.kind === 'brainstorm' || input.action.kind === 'plan') && input.planned.length > 0) {
    const blocks = input.planned.map((chapter, i) => {
      const n = input.chapters.length + i + 1;
      const title = fill(chapter.title).trim();
      const beats = chapter.beats
        .map((b) => fill(b).trim())
        .filter((b) => b !== '')
        .map((b) => '- ' + b);
      return [title === '' ? `Chapter ${n}` : `Chapter ${n}: ${title}`, ...beats].join('\n');
    });
    parts.push('## Planned ahead\n' + blocks.join('\n\n'));
  }
  const shares = chapterShares(input.chapters, input.older);
  // the older chapters are the leading ones; chapterShares gives none unless at least one of them has a summary
  const olderCount = shares.filter((share) => share !== 'full').length;
  // a plan ask carries the story inside its user message, summaries included (below)
  if (olderCount > 0 && input.action.kind !== 'plan') {
    const lead =
      olderCount === 1
        ? 'Chapter 1 is given here as a summary. The chapters after it follow in full.'
        : `Chapters 1 to ${olderCount} are given here as summaries. The chapters after them follow in full.`;
    const entries = input.chapters.slice(0, olderCount).map((chapter, i) => {
      const label = chapterLabel(i + 1, fill(chapter.title ?? ''));
      return shares[i] === 'summary' ? label + '\n' + fill(chapter.summary ?? '').trim() : label + ' (given in full below)';
    });
    parts.push([SUMMARIES_HEADING + '\n' + lead, ...entries].join('\n\n'));
  }
  if (parts.length > 0) messages.push({ role: 'system', content: parts.join('\n\n') });

  // A plan ask carries the chapters inside its one user message (below): sent as the model's own earlier replies, a
  // long run of chapters makes the next reply come out as another chapter instead of the JSON asked for.
  if (input.action.kind !== 'plan') for (const [i, chapter] of input.chapters.entries()) if (shares[i] !== 'summary') messages.push({ role: 'assistant', content: chapter.body });

  const { action } = input;
  // the writer's own text is what the list is about: said last, after the chapters, where it is not lost among them
  const banned = bannedInstruction(input.banned ?? []);
  if (action.kind === 'brainstorm') {
    if (action.draft !== null) {
      messages.push({
        role: 'assistant',
        content: '[Current draft of Chapter ' + action.chapterNumber + ']\n\n' + action.draft,
      });
    }
    const instruction = fill(input.brainstormInstruction).trim();
    if (instruction) messages.push({ role: 'system', content: instruction });
    messages.push({ role: 'user', content: action.question });
  } else if (action.kind === 'rewrite') {
    if (banned) messages.push({ role: 'system', content: banned });
    const instruction = action.instruction.trim() || REWRITE_DEFAULT_INSTRUCTION;
    const values: Record<string, string> = { n: String(action.chapterNumber), marked: action.marked, instruction };
    messages.push({ role: 'user', content: REWRITE_TEMPLATE.replace(/\{(n|marked|instruction)\}/g, (_match, key: string) => values[key]!) });
  } else if (action.kind === 'plan') {
    const story = input.chapters.length === 0 ? [] : ['## The story so far\n\n' + input.chapters.map((chapter, i) => (shares[i] === 'summary' ? `[Summary of ${chapterLabel(i + 1, fill(chapter.title ?? ''))}]\n\n` + fill(chapter.summary ?? '').trim() : chapter.body)).join('\n\n---\n\n'), '---'];
    messages.push({ role: 'user', content: [...story, action.instruction, action.request, PLAN_REMINDER].join('\n\n') });
  } else {
    if (banned) messages.push({ role: 'system', content: banned });
    const filled = fill(action.template).replace(/\{(n|guide)\}/g, (_match, key: string) =>
      key === 'n' ? String(action.chapterNumber) : action.guide,
    );
    messages.push({ role: 'user', content: filled });
  }

  return messages;
}

/**
 * Estimates the token count of a message list as one token per four characters, rounded up.
 * @param messages the messages to measure
 * @returns the estimated token count
 */
export function estimateTokens(messages: ChatMessage[]): number {
  const chars = messages.reduce((sum, m) => sum + m.content.length, 0);
  return Math.ceil(chars / 4);
}

/**
 * Compares an estimate against the model's context length.
 * @param estimate the estimated prompt tokens
 * @param contextLength the model's context length, or null when unknown
 * @returns the estimate, the limit, and whether the estimate is at or above 85% of the limit
 */
export function budget(estimate: number, contextLength: number | null): Budget {
  return {
    estimate,
    limit: contextLength,
    warn: contextLength !== null && estimate >= WARN_RATIO * contextLength,
  };
}

import type { ChatMessage, Usage } from '#lib/server/llm/client';
import { requestClearedText } from '#lib/server/workbench/generations';

/** "What was sent" for one generation, ready to show: the request parameters, every message verbatim, size and usage. */
export type RequestView = {
  model: string;
  temperature: string;
  maxTokens: string;
  reasoning: string;
  messages: { role: ChatMessage['role']; content: string }[];
  estimate: number;
  usage: string;
  /** The sentence to show instead of the request when its stored copy was cleared, else null. */
  clearedText: string | null;
};

/**
 * Formats provider-reported usage for the "what was sent" view.
 * @param u the stored usage, or null when the provider reported none
 */
function usageText(u: Usage): string {
  if (!u) return 'Usage: not reported';
  const reasoning = u.reasoningTokens !== undefined ? ` (${u.reasoningTokens} reasoning)` : '';
  return `Usage: ${u.promptTokens} prompt tokens, ${u.completionTokens} completion tokens${reasoning}`;
}

/**
 * Turns a generation's stored request (as the data facade returns it) into what the "what was sent" view shows, with
 * the texts of the legacy view.
 * @param view the stored request body, its messages, the size estimate and the reported usage
 */
export function toRequestView(view: { body: Record<string, unknown>; messages: ChatMessage[]; estimate: number; usage: Usage; cleared?: boolean }): RequestView {
  const b = view.body as Record<string, unknown> & { reasoning?: { effort?: unknown } };
  return {
    model: String(b.model),
    temperature: String(b.temperature),
    maxTokens: String(b.max_tokens),
    reasoning: String(b.reasoning_effort ?? b.reasoning?.effort ?? 'off'),
    messages: view.messages.map((m) => ({ role: m.role, content: m.content })),
    estimate: view.estimate,
    usage: usageText(view.usage),
    clearedText: view.cleared ? requestClearedText() : null,
  };
}

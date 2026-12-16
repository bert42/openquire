import type { ChatMessage, ChatParams } from '../llm/client';
import { UserError } from '../errors';
import { estimateTokens } from '../workbench/context';
import type { ModelSettingsRow, Role } from './settings';

/**
 * A request ready to send for one role: the chat parameters built from the role's resolved settings, and how its
 * messages measure against the model's context (estimate in tokens; limit null when the context length is unknown).
 */
export type ModelRequest = { role: Role; params: ChatParams; estimate: number; limit: number | null };

/**
 * The request for a role's resolved settings and the messages to send: the one place the chat parameters are built
 * from a settings row (model, temperature, output limit, reasoning effort) and the messages are measured. It never
 * refuses; see refuseOverContext.
 * @param settings the role's resolved settings (resolveModel or resolveGlobalModel), with a model
 * @param messages the exact messages to send
 */
export function modelRequest(settings: ModelSettingsRow, messages: ChatMessage[]): ModelRequest {
  return {
    role: settings.role,
    params: { model: settings.model!, messages, temperature: settings.temperature, maxTokens: settings.max_tokens, reasoningEffort: settings.reasoning_effort },
    estimate: estimateTokens(messages),
    limit: settings.context_length,
  };
}

/**
 * Refuses a request whose estimate is over its model's context length; does nothing when it fits or the length is
 * unknown.
 * @param request the measured request (modelRequest)
 * @throws UserError 400 "This needs about N tokens, but the editor|writer model takes M. Choose a model with a larger
 *   context in the editor|writer settings."
 */
export function refuseOverContext(request: ModelRequest): void {
  const { role, estimate, limit } = request;
  if (limit === null || estimate <= limit) return;
  throw new UserError(
    `This needs about ${estimate.toLocaleString('en')} tokens, but the ${role} model takes ${limit.toLocaleString('en')}. Choose a model with a larger context in the ${role} settings.`,
    400,
  );
}

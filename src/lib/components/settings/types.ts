import type { ModelInfo } from '#lib/server/llm/client';
import type { TestVerdict } from '#lib/server/data';
import type { Notice, RefusalLink, SettingsScope } from '#lib/results/scopes';

/** The values of the connection form as typed (never the API key, which is not sent back to the page). */
export type ConnectionDraft = {
  id?: number;
  name: string;
  baseUrl: string;
  apiKeyEnv: string;
  timeoutMs: string;
  extraHeaders: string;
};

export type { ConnectionStatusView } from '#lib/server/data';

/** The result of a Test model run. */
export type ModelTest = { ms: number; promptTokens: number | null; completionTokens: number | null; content: string };

/** The slim verdict a save-and-test action answers with (the model list itself is not sent back). */
export type SaveVerdict = { status: 'works'; count: number } | { status: 'failing'; message: string; hint: string };

/** The model settings form's values (writer or editor) as text, so a refused save can show exactly what was typed. */
export type ModelSettingsDraft = {
  connection_id: string;
  model: string;
  model_custom: string;
  temperature: string;
  max_tokens: string;
  reasoning_effort: string;
  context_length: string;
  prompt: string;
};

/** The model settings form fields, in the order the form posts them. */
export const MODEL_SETTINGS_FIELDS = ['connection_id', 'model', 'model_custom', 'temperature', 'max_tokens', 'reasoning_effort', 'context_length', 'prompt'] as const satisfies readonly (keyof ModelSettingsDraft)[];

/**
 * What a writer or editor save action returns: success with a notice, or a refusal with the typed values and the
 * offending field.
 */
export type ModelSettingsResult = {
  ok?: true;
  notice?: Notice;
  error?: string;
  field?: string;
  link?: RefusalLink;
  values?: ModelSettingsDraft;
} | null | undefined;

/**
 * The saved writer or editor settings as form values.
 * @param s the saved settings
 */
export function draftOfModelSettings(s: {
  connection_id: number | null;
  model: string | null;
  temperature: number;
  max_tokens: number;
  reasoning_effort: string;
  context_length: number | null;
  prompt: string;
}): ModelSettingsDraft {
  return {
    connection_id: s.connection_id === null ? '' : String(s.connection_id),
    model: s.model ?? '',
    model_custom: '',
    temperature: String(s.temperature),
    max_tokens: String(s.max_tokens),
    reasoning_effort: s.reasoning_effort,
    context_length: s.context_length === null ? '' : String(s.context_length),
    prompt: s.prompt,
  };
}

/**
 * What the settings form actions return. `scope` names the block the result belongs to (SettingsScope): `new` (the
 * add form), `conn-<id>` (an edit form), `test-<id>` (a card's test result area), `delete`, `writer` or `editor`
 * (that role's settings card).
 */
export type SettingsForm = {
  ok?: true;
  error?: string;
  link?: RefusalLink;
  scope?: SettingsScope;
  draft?: ConnectionDraft;
  models?: ModelInfo[];
  /** The outcome of a connection test: slim from a save-and-test, with models from Test again. */
  verdict?: SaveVerdict | TestVerdict;
  tested?: ModelTest;
  notice?: Notice;
  field?: string;
  values?: ModelSettingsDraft;
} | null | undefined;

/** Form values of a blank add form. */
export const BLANK_DRAFT: ConnectionDraft = { name: '', baseUrl: '', apiKeyEnv: '', timeoutMs: '120000', extraHeaders: '{}' };

/** The picture settings form's values as text, so a refused save can show exactly what was typed. */
export type PictureSettingsDraft = {
  connection_id: string;
  model: string;
  model_custom: string;
  size: string;
  style: string;
  sceneStyle: string;
};

/** What a picture settings save returns: success with a notice, or a refusal with the typed values and the field. */
export type PictureSettingsResult = {
  ok?: true;
  notice?: Notice;
  scope?: SettingsScope;
  error?: string;
  field?: string;
  link?: RefusalLink;
  values?: PictureSettingsDraft;
} | null | undefined;

/**
 * The saved picture settings as form values.
 * @param s the saved settings
 */
export function draftOfPictureSettings(s: { connectionId: number | null; model: string | null; size: string; style: string; sceneStyle: string }): PictureSettingsDraft {
  return {
    connection_id: s.connectionId === null ? '' : String(s.connectionId),
    model: s.model ?? '',
    model_custom: '',
    size: s.size,
    style: s.style,
    sceneStyle: s.sceneStyle,
  };
}

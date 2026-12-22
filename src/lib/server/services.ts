import type { Database } from 'bun:sqlite';
import { bannedProblem } from '#lib/text/banned';
import { DEFAULT_TIMEOUT_MS, ENV_KEY_REFUSED_TEXT, connections, maskedKeyOf, parseExtraHeaders, resolveConn, type ConnectionRow } from './connections/repo';
import { TEST_TIMEOUT_MS, describeFailure, type Failure } from './connections/status';
import { UserError } from './errors';
import { parseStChat } from './import/st-chat';
import { splitText, type Candidate } from './import/text';
import {
  NOT_ALLOWED_TEXT,
  OutboundRefused,
  cacheModels,
  cachedModels,
  checkUrlShape,
  connectionTestAllowed,
  forgetModels,
  outboundPolicy,
  takeConnectionTest,
  takeModelList,
} from './policy/outbound';
import { LlmError, chatOnce, listModels, sortModels, type ChatMessage, type Conn, type ModelInfo, type ReasoningEffort, type Usage } from './llm/client';
import { dropReworkOf, reworkOf } from './review/rework';
import { editorSettings, writerSettings, type ModelSettingsRow, type Role } from './models/settings';
import { characters } from './characters/repo';
import { refuseTakenName } from './characters/service';
import { nameKey } from '#lib/text/same-name';
import { stories, type StoryRow } from './stories/repo';
import { chapters, type ChapterRow } from './storyline/repo';
import { estimateTokens } from './workbench/context';
import { generationUsage, getGeneration } from './workbench/generations';

type Env = Record<string, string | undefined>;

/** Submitted form fields by name (e.g. Object.fromEntries of a FormData); non-string values count as absent. */
export type FormFields = Record<string, unknown>;

/** The story fields the settings and workbench pages autosave one at a time. */
export const STORY_FIELDS = ['title', 'kicker', 'byline', 'lede', 'notes', 'idea_pad', 'premise', 'plan_lean', 'generate_template', 'brainstorm_template', 'user_name', 'banned_phrases'] as const;
export type StoryField = (typeof STORY_FIELDS)[number];

/** A saved connection as the settings page shows it: the key masked, never in full. */
export type MaskedConnection = Omit<ConnectionRow, 'api_key'> & { maskedKey: string | null };

/** The values the model fields of a form set on a character or an editor settings row. */
type ModelValues = { connection_id: number | null; model: string | null; temperature: number; max_tokens: number; reasoning_effort: ReasoningEffort; context_length: number | null };

/** Reads a form field as a string (not trimmed), or ''. */
function raw(form: FormFields, k: string): string {
  const v = form[k];
  return typeof v === 'string' ? v : '';
}

/** Parses a whole number from form text; undefined when blank, invalid or not positive. */
function wholeNumber(text: string): number | undefined {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return undefined;
  const n = Number(t);
  return n > 0 ? n : undefined;
}

/** Shown when a hosted account has used its connection tests and model-list fetches for the hour. */
export const TOO_MANY_TESTS_TEXT = 'Too many connection tests for now. Try again in an hour.';
export { ENV_KEY_REFUSED_TEXT };

/**
 * Counts one explicit connection test (Save and test, Test again, Try a model) against the database's hourly limit
 * (hosted mode only).
 * @param db open database
 * @throws UserError 429 when the hour's tests are used up
 */
function countTest(db: Database): void {
  if (!takeConnectionTest(db)) throw new UserError(TOO_MANY_TESTS_TEXT, 429);
}

/** Plain-words message for a failed provider call; unexpected errors are logged with their stack. */
function failureMessage(e: unknown): string {
  if (e instanceof LlmError) return e.message;
  console.error(e);
  return `Unexpected error: ${e instanceof Error ? e.message : String(e)}`;
}

/** Loads a story of the owner, or refuses with a 404. */
function storyOf(db: Database, ownerId: number, storyId: number): StoryRow {
  const story = stories.get(db, ownerId, storyId);
  if (!story) throw new UserError('Story not found', 404);
  return story;
}

/** Loads a chapter whose story belongs to the owner, or refuses with a 404. */
function chapterOf(db: Database, ownerId: number, chapterId: number): ChapterRow {
  const chapter = chapters.get(db, chapterId);
  if (!chapter || !stories.get(db, ownerId, chapter.story_id)) throw new UserError('Chapter not found', 404);
  return chapter;
}

/** Loads a connection, or refuses with a 404. */
function connectionOf(db: Database, id: number): ConnectionRow {
  const row = connections.get(db, id);
  if (!row) throw new UserError('Connection not found.', 404);
  return row;
}

/** Reads a field that may repeat (a string, or an array of them, as FormData.getAll gives); other values are dropped. */
function many(form: FormFields, k: string): string[] {
  const v = form[k];
  const all = Array.isArray(v) ? v : [v];
  return all.filter((x): x is string => typeof x === 'string');
}

/**
 * Refuses a title another of the user's stories already has (compared by nameKey: trimmed, inner spaces collapsed,
 * ignoring case). Old stories that already share a title are not touched; only setting a clashing title is refused.
 * @param db open database
 * @param ownerId owning user
 * @param title the title as typed
 * @param exceptId the story being renamed (it never clashes with itself)
 * @throws UserError 409 (field title) when another of the user's stories has that title
 */
function refuseTakenTitle(db: Database, ownerId: number, title: string, exceptId?: number): void {
  const key = nameKey(title);
  if (stories.list(db, ownerId).some((s) => s.id !== exceptId && nameKey(s.title) === key)) throw new UserError(`A story titled "${title.trim()}" already exists.`, 409, { field: 'title' });
}

/**
 * Creates a story from the new-story form. The cast is the picked characters in the order given, then one new library
 * character per name typed (blank names are skipped). No character is created otherwise: with none picked or typed the
 * story starts with no cast.
 * @param db open database
 * @param ownerId owning user
 * @param form `title`; `characters`: ids of the owner's characters (one or more); `newCharacter`: names to create
 * @returns the new story id
 * @throws UserError 400 (field title) when the title is blank; 409 (field title) when another of the user's stories has
 *   that title; 404 when a picked character is not the owner's (or no character at all); 409 when a new name is one a
 *   library character has, or repeats a new name before it; nothing is created then
 */
export function createStory(db: Database, ownerId: number, form: FormFields): number {
  const title = raw(form, 'title').trim();
  if (!title) throw new UserError('Title is required.', 400, { field: 'title' });
  refuseTakenTitle(db, ownerId, title);
  const cast = many(form, 'characters').map((text) => {
    const id = /^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN;
    const row = Number.isSafeInteger(id) ? characters.owned(db, ownerId, id) : null;
    if (!row) throw new UserError('Character not found', 404);
    return row.id;
  });
  const newCharacters = many(form, 'newCharacter')
    .map((n) => n.trim())
    .filter((n) => n !== '');
  const typed = new Set<string>();
  for (const name of newCharacters) {
    refuseTakenName(db, ownerId, name);
    if (typed.has(nameKey(name))) throw new UserError(`A character named "${name}" already exists.`, 409);
    typed.add(nameKey(name));
  }
  return stories.create(db, ownerId, { title, cast, newCharacters });
}

/**
 * Saves one story field (autosave). The title and your name may not be blank, the title may not be another of the
 * user's stories' title, and the banned phrases must fit their limits (bannedProblem).
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param field one of STORY_FIELDS
 * @param value the field's text, as typed
 * @throws UserError 404 when the story does not exist for this owner, 400 for an unknown field or a blank title or
 *   name, 409 for a title another of the user's stories has
 */
export function saveStoryField(db: Database, ownerId: number, storyId: number, field: string, value: string): void {
  const story = storyOf(db, ownerId, storyId);
  if (!(STORY_FIELDS as readonly string[]).includes(field)) throw new UserError(`Unknown story field: ${field}`, 400);
  if (field === 'title' && value.trim() === '') throw new UserError('Title cannot be empty.', 400, { field });
  if (field === 'title') refuseTakenTitle(db, ownerId, value, story.id);
  if (field === 'user_name' && value.trim() === '') throw new UserError('Your name cannot be empty.', 400, { field });
  if (field === 'banned_phrases') {
    const problem = bannedProblem(value);
    if (problem) throw new UserError(problem, 400, { field });
  }
  stories.update(db, ownerId, story.id, { [field as StoryField]: value });
}

/**
 * Appends a brainstorm selection to the idea pad under a dated heading.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param text the selected text (trimmed)
 * @param chapter the brainstorm's chapter number, as submitted
 * @returns the idea pad after the append
 * @throws UserError 404 (no story), 400 (nothing to add, or the chapter is not a positive whole number)
 */
export function appendToPad(db: Database, ownerId: number, storyId: number, text: string, chapter: string): string {
  const story = storyOf(db, ownerId, storyId);
  const t = text.trim();
  const n = wholeNumber(chapter);
  if (!t) throw new UserError('Nothing to add to the idea pad.', 400);
  if (n === undefined) throw new UserError('Chapter must be a positive whole number.', 400);
  stories.appendToPad(db, ownerId, story.id, t, n);
  return stories.get(db, ownerId, story.id)!.idea_pad;
}

/**
 * Lists the models of a connection for the writer and editor settings forms, sorted; a failure becomes a warning, not an error.
 * In hosted mode a list is kept per connection for 10 minutes, and each fetch (not a kept list) counts against the hourly
 * cap on list fetches; over it the warning is the connection-test sentence. Local mode fetches every time.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param connectionId the connection, or null for none
 */
export async function listModelsFor(db: Database, env: Env, connectionId: number | null): Promise<{ models: ModelInfo[]; warning?: string }> {
  if (connectionId === null) return { models: [] };
  const row = connections.get(db, connectionId);
  if (!row) return { models: [], warning: 'That connection no longer exists.' };
  const kept = cachedModels(db, row.id);
  if (kept) return { models: kept };
  if (!takeModelList(db)) return { models: [], warning: TOO_MANY_TESTS_TEXT };
  try {
    const models = sortModels(await listModels(resolveConn(row, env, db), db));
    cacheModels(db, row.id, models);
    return { models };
  } catch (e) {
    return { models: [], warning: failureMessage(e) };
  }
}

/**
 * Validates the model fields of the writer and editor settings forms (connection_id, model, model_custom,
 * temperature, max_tokens, reasoning_effort, context_length) and lists the models of the chosen connection. The context
 * length is the one typed, else the one the connection reports for the model; a stale auto-filled number (unchanged
 * while the model changed) is re-derived. A failed listing is a warning, only when a model is set. No transaction
 * spans the network call.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param form the submitted fields
 * @param current the stored values the form was filled from
 * @throws UserError 400 with extra.field naming the offending field
 */
async function modelFieldsOf(
  db: Database,
  env: Env,
  form: FormFields,
  current: { model: string | null; temperature: number; context_length: number | null },
): Promise<{ values: ModelValues; models: ModelInfo[]; warning?: string }> {
  const fail = (field: string, message: string) => new UserError(message, 400, { field });
  const temperature = Number(raw(form, 'temperature').trim() || current.temperature);
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) throw fail('temperature', 'Temperature must be a number between 0 and 2.');
  const maxTokens = wholeNumber(raw(form, 'max_tokens'));
  if (maxTokens === undefined) throw fail('max_tokens', 'Max output tokens must be a positive whole number.');
  const effort = raw(form, 'reasoning_effort');
  if (!['off', 'low', 'medium', 'high'].includes(effort)) throw fail('reasoning_effort', 'Reasoning effort must be off, low, medium or high.');
  const connText = raw(form, 'connection_id').trim();
  const connectionId = connText ? wholeNumber(connText) : null;
  if (connectionId === undefined || (connectionId !== null && !connections.get(db, connectionId))) throw fail('connection_id', 'Choose one of the saved connections.');
  const model = raw(form, 'model_custom').trim() || raw(form, 'model').trim() || null;
  const ctxText = raw(form, 'context_length').trim();
  // An untouched field (same value as stored) after a model change is the old auto-filled number, not a typed one.
  const untouchedStale = model !== current.model && (wholeNumber(ctxText) ?? null) === current.context_length;
  const manualCtx = untouchedStale ? undefined : wholeNumber(ctxText);
  if (ctxText && !untouchedStale && manualCtx === undefined) throw fail('context_length', 'Context length must be a positive whole number or blank.');

  const { models, warning } = await listModelsFor(db, env, connectionId);
  const contextLength = manualCtx ?? (model ? (models.find((m) => m.id === model)?.contextLength ?? null) : null);
  const values: ModelValues = { connection_id: connectionId, model, temperature, max_tokens: maxTokens, reasoning_effort: effort as ReasoningEffort, context_length: contextLength };
  return { values, models, ...(model && warning ? { warning } : {}) };
}

/** The settings API of a role. */
const settingsOf = (role: Role) => (role === 'editor' ? editorSettings : writerSettings);

/**
 * Gives a story its own settings for a role (a copy of the global ones) or takes them away.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param role editor or writer
 * @param on true to override, false to use the global settings again
 * @throws UserError 404 when the story does not exist for this owner
 */
function setModelOverride(db: Database, ownerId: number, storyId: number, role: Role, on: boolean): void {
  storyOf(db, ownerId, storyId);
  settingsOf(role).setOverride(db, storyId, on);
}

/**
 * Gives a story its own writer settings (a copy of the global ones) or takes them away.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param on true to override, false to use the global settings again
 * @throws UserError 404 when the story does not exist for this owner
 */
export function setWriterOverride(db: Database, ownerId: number, storyId: number, on: boolean): void {
  setModelOverride(db, ownerId, storyId, 'writer', on);
}

/**
 * Gives a story its own editor settings (a copy of the global ones) or takes them away.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param on true to override, false to use the global settings again
 * @throws UserError 404 when the story does not exist for this owner
 */
export function setEditorOverride(db: Database, ownerId: number, storyId: number, on: boolean): void {
  setModelOverride(db, ownerId, storyId, 'editor', on);
}

/**
 * Validates and saves a role's settings form: the global set, or (storyId given) the story's own, which must exist.
 * The model fields (see modelFieldsOf), plus `prompt`. The models are listed before the (single-statement) write.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param ownerId owning user
 * @param storyId the story whose own settings to save, or null for the global ones
 * @param role editor or writer
 * @param form the settings form's fields
 * @returns the saved settings, the models of their connection and a listing warning, if any
 * @throws UserError 404 (no story, or it has no settings of its own), 400 with extra.field naming the offending field
 */
async function saveModelSettings(
  db: Database,
  env: Env,
  ownerId: number,
  storyId: number | null,
  role: Role,
  form: FormFields,
): Promise<{ settings: ModelSettingsRow; models: ModelInfo[]; warning?: string }> {
  const api = settingsOf(role);
  let current: ModelSettingsRow;
  if (storyId === null) {
    current = api.global(db);
  } else {
    storyOf(db, ownerId, storyId);
    const own = api.override(db, storyId);
    if (!own) throw new UserError(`This story uses the global ${role} settings; switch on its own settings first`, 404);
    current = own;
  }
  const { values, models, warning } = await modelFieldsOf(db, env, form, current);
  api.update(db, current.id, { ...values, prompt: raw(form, 'prompt') });
  const settings = storyId === null ? api.global(db) : api.override(db, storyId)!;
  return { settings, models, ...(warning ? { warning } : {}) };
}

/**
 * Validates and saves the writer form: the global writer settings, or the story's own.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param ownerId owning user
 * @param storyId the story whose own settings to save, or null for the global ones
 * @param form the writer form's fields
 * @returns the saved settings, the models of their connection and a listing warning, if any
 * @throws UserError as saveModelSettings
 */
export async function saveWriterSettings(
  db: Database,
  env: Env,
  ownerId: number,
  storyId: number | null,
  form: FormFields,
): Promise<{ settings: ModelSettingsRow; models: ModelInfo[]; warning?: string }> {
  return saveModelSettings(db, env, ownerId, storyId, 'writer', form);
}

/**
 * Validates and saves the editor form: the global editor settings, or the story's own.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param ownerId owning user
 * @param storyId the story whose own settings to save, or null for the global ones
 * @param form the editor form's fields
 * @returns the saved settings, the models of their connection and a listing warning, if any
 * @throws UserError as saveModelSettings
 */
export async function saveEditorSettings(
  db: Database,
  env: Env,
  ownerId: number,
  storyId: number | null,
  form: FormFields,
): Promise<{ settings: ModelSettingsRow; models: ModelInfo[]; warning?: string }> {
  return saveModelSettings(db, env, ownerId, storyId, 'editor', form);
}

/**
 * Validates and saves the connection form (create, or update when id is given). A blank key keeps the stored one.
 * With an outbound policy on the database (hosted mode) the address must pass the part of the rule that needs no lookup
 * (https, port 443, no user name or password, no private IP literal), and a key from an environment variable is refused.
 * @param db open database
 * @param form id, name, baseUrl, apiKey, apiKeyEnv, timeoutMs, extraHeaders
 * @returns the connection id
 * @throws UserError 404 when the id names no connection, 400 for invalid fields, a refused address or key source, or a
 *   duplicate name
 */
export function saveConnection(db: Database, form: FormFields): number {
  const field = (k: string) => raw(form, k).trim();
  const idText = field('id');
  const id = idText ? Number(idText) : undefined;
  if (id !== undefined && (!Number.isInteger(id) || !connections.get(db, id))) throw new UserError('Not found', 404);
  const name = field('name');
  const baseUrl = field('baseUrl');
  const extraHeaders = field('extraHeaders') || '{}';
  if (!name) throw new UserError('Name is required.', 400);
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new UserError('Base URL must be a full URL, e.g. https://openrouter.ai/api/v1', 400);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UserError('Base URL must start with http:// or https://', 400);
  const policy = outboundPolicy(db);
  if (policy) {
    try {
      checkUrlShape(policy, url);
    } catch (e) {
      if (e instanceof OutboundRefused) throw new UserError(NOT_ALLOWED_TEXT, 400);
      throw e;
    }
    if (field('apiKeyEnv')) throw new UserError(ENV_KEY_REFUSED_TEXT, 400);
  }
  const timeoutMs = Number(field('timeoutMs') || String(DEFAULT_TIMEOUT_MS));
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) throw new UserError('Timeout must be a whole number of milliseconds.', 400);
  try {
    parseExtraHeaders(extraHeaders);
  } catch (e) {
    throw new UserError((e as Error).message, 400);
  }
  try {
    const saved = connections.save(db, { id, name, baseUrl, apiKey: field('apiKey'), apiKeyEnv: field('apiKeyEnv'), timeoutMs, extraHeaders });
    forgetModels(db, saved);
    return saved;
  } catch (e) {
    if (String(e instanceof Error ? e.message : e).includes('UNIQUE')) throw new UserError(`A connection named "${name}" already exists.`, 400);
    throw e;
  }
}

/**
 * Deletes a connection (characters using it are left without one). Deleting a missing one does nothing.
 * @param db open database
 * @param id connection id
 */
export function deleteConnection(db: Database, id: number): void {
  connections.remove(db, id);
  forgetModels(db, id);
}

/** A chosen connection's last test outcome, as pages that show a warning need it. */
export type ConnectionStatusView = { status: 'works' | 'failing' | null; testedAt: string | null };

/**
 * The last test outcome of a connection.
 * @param db open database
 * @param id connection id
 * @returns the status and time, or null when the connection does not exist
 */
export async function connectionStatus(db: Database, id: number): Promise<ConnectionStatusView | null> {
  const row = connections.get(db, id);
  return row ? { status: row.test_status, testedAt: row.tested_at } : null;
}

/** The outcome of testing a connection: its models, or the failure with its hint. */
export type TestVerdict = { status: 'works'; models: ModelInfo[] } | { status: 'failing'; failure: Failure };

/** The text stored for a failed test: the message, then the hint on its own line when there is one. */
function failureText(failure: Failure): string {
  return failure.hint ? `${failure.message}\n${failure.hint}` : failure.message;
}

/**
 * Tests a connection by listing its models, waits at most limitMs for the answer and records the outcome on the
 * connection. A provider failure is a failing verdict, not a thrown error.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param id connection id
 * @param limitMs the test's own time limit (defaults to TEST_TIMEOUT_MS), not the connection's generation timeout
 * @returns the verdict; a failure is also stored on the connection
 * @throws UserError 404 when the connection does not exist, 429 when the hour's tests are used up (hosted mode)
 */
export async function testConnection(db: Database, env: Env, id: number, limitMs: number = TEST_TIMEOUT_MS): Promise<TestVerdict> {
  const row = connectionOf(db, id);
  countTest(db);
  const target = { baseUrl: row.base_url, apiKeyEnv: row.api_key_env };
  let conn: Conn;
  try {
    conn = resolveConn(row, env, db);
  } catch (e) {
    forgetModels(db, id);
    const failure = describeFailure(e, target, limitMs);
    connections.recordTest(db, id, { status: 'failing', error: failureText(failure) });
    return { status: 'failing', failure };
  }
  try {
    const models = sortModels(await listModels({ ...conn, timeoutMs: limitMs }, db));
    connections.recordTest(db, id, { status: 'works', models: models.length });
    cacheModels(db, id, models);
    return { status: 'works', models };
  } catch (e) {
    forgetModels(db, id);
    const failure = describeFailure(e, target, limitMs);
    connections.recordTest(db, id, { status: 'failing', error: failureText(failure) });
    return { status: 'failing', failure };
  }
}

/**
 * Saves the connection form, then tests the saved connection. A refused form throws before anything is tested; with the
 * hour's tests used up (hosted mode) nothing is saved either.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param form the connection form's fields
 * @param limitMs the test's own time limit (defaults to TEST_TIMEOUT_MS)
 * @returns the saved connection's id and the test's verdict
 * @throws UserError as saveConnection, and 429 when the hour's tests are used up
 */
export async function saveAndTestConnection(db: Database, env: Env, form: FormFields, limitMs: number = TEST_TIMEOUT_MS): Promise<{ id: number; verdict: TestVerdict }> {
  if (!connectionTestAllowed(db)) throw new UserError(TOO_MANY_TESTS_TEXT, 429);
  const id = saveConnection(db, form);
  return { id, verdict: await testConnection(db, env, id, limitMs) };
}

/**
 * Tests a model with a tiny pinned request ("Reply with the single word: pong").
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param id connection id
 * @param model the model id (trimmed)
 * @returns the latency, the reported token counts (null when not reported) and the trimmed reply
 * @throws UserError 404 (no connection), 400 (no model id), 429 when the hour's tests are used up (hosted mode), 502
 *   naming the provider failure
 */
export async function testModel(
  db: Database,
  env: Env,
  id: number,
  model: string,
): Promise<{ ms: number; promptTokens: number | null; completionTokens: number | null; content: string }> {
  const row = connectionOf(db, id);
  const m = model.trim();
  if (!m) throw new UserError('Enter a model id to test.', 400);
  countTest(db);
  try {
    const r = await chatOnce(resolveConn(row, env, db), {
      model: m,
      messages: [{ role: 'user', content: 'Reply with the single word: pong' }],
      maxTokens: 64,
      reasoningEffort: 'off',
      temperature: 0,
    }, db);
    return { ms: r.ms, promptTokens: r.usage?.promptTokens ?? null, completionTokens: r.usage?.completionTokens ?? null, content: r.content.trim() };
  } catch (e) {
    throw new UserError(failureMessage(e), 502);
  }
}

/**
 * Splits pasted text and uploaded files (or a SillyTavern chat) into candidate chapters for the import preview.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param input source 'chat' (the first file is a .jsonl chat) or anything else for text; mode 'whole' or split;
 *   the pasted text; the uploaded files' contents in upload order
 * @throws UserError 404 (no story), 400 (nothing to import, or the input cannot be read)
 */
export function importPreview(db: Database, ownerId: number, storyId: number, input: { source: string; mode: string; text: string; files: string[] }): Candidate[] {
  storyOf(db, ownerId, storyId);
  try {
    if (input.source === 'chat') {
      if (input.files.length === 0) throw new UserError('Choose a SillyTavern chat file (.jsonl) first.', 400);
      return parseStChat(input.files[0]!);
    }
    const mode = input.mode === 'whole' ? 'whole' : 'split';
    const inputs = [input.text, ...input.files].filter((t) => t.trim() !== '');
    if (inputs.length === 0) throw new UserError('Paste some text or choose a file first.', 400);
    return inputs.flatMap((t) => splitText(t, mode));
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw new UserError(`Could not read the import: ${err instanceof Error ? err.message : String(err)}`, 400);
  }
}

/**
 * Adds the checked candidates of the import preview as imported chapters, in one transaction.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param form count, then body_i and include_i (present when checked) for each candidate i
 * @returns how many chapters were added
 * @throws UserError 404 (no story), 400 when the count is missing or invalid
 */
export function importCommit(db: Database, ownerId: number, storyId: number, form: FormFields): number {
  const story = storyOf(db, ownerId, storyId);
  const count = Number(form['count']);
  if (!Number.isInteger(count) || count < 0) throw new UserError('The import list is missing.', 400);
  return db.transaction(() => {
    let n = 0;
    for (let i = 0; i < count; i++) {
      const body = form[`body_${i}`];
      if (form[`include_${i}`] !== undefined && typeof body === 'string' && body.trim() !== '') {
        chapters.add(db, story.id, body, 'imported');
        n++;
      }
    }
    return n;
  })();
}

/**
 * Saves a chapter's text (autosave); edits close together share one revision. Refused while the chapter has an open
 * rework, whose save would otherwise overwrite the edit.
 * @param db open database
 * @param ownerId owning user
 * @param chapterId chapter id
 * @param body the submitted text; anything but a string is refused
 * @throws UserError 404 (no chapter for this owner), 400 (no text), 409 (the chapter is being reworked)
 */
export function saveChapter(db: Database, ownerId: number, chapterId: number, body: unknown): void {
  const chapter = chapterOf(db, ownerId, chapterId);
  if (typeof body !== 'string') throw new UserError('Chapter text is missing.', 400);
  if (reworkOf(db, chapter.id)) throw new UserError('This chapter is being reworked. Resume or discard the rework first.', 409);
  chapters.update(db, chapter.id, body);
}

/**
 * Deletes a story for good: its chapters and their revisions, notes, plan, drafts, checks, picture and its own model
 * settings all go with it. The characters stay in the library. Refused while the model is working on the story.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404 when the story is not the user's; 409 while a run of this story is pending or streaming
 */
export function deleteStory(db: Database, ownerId: number, storyId: number): void {
  const story = stories.get(db, ownerId, storyId);
  if (!story) throw new UserError('Story not found', 404);
  const live = db
    .query("SELECT 1 FROM generations g LEFT JOIN threads t ON t.id = g.thread_id WHERE g.status IN ('pending','streaming') AND (g.story_id = ? OR t.story_id = ?) LIMIT 1")
    .get(story.id, story.id);
  if (live) throw new UserError('The model is still working on this story. Stop it or wait until it is done, then delete the story.', 409);
  db.query('DELETE FROM stories WHERE id = ? AND owner_id = ?').run(story.id, ownerId);
}

/**
 * Moves a chapter to the trash, discarding its open rework first (stopping any run in it). Does nothing for a missing
 * or already deleted chapter.
 * @param db open database
 * @param id chapter id
 */
export function removeChapter(db: Database, id: number): void {
  const chapter = chapters.get(db, id);
  if (!chapter || chapter.deleted_at !== null) return;
  db.transaction(() => {
    dropReworkOf(db, id);
    chapters.remove(db, id);
  })();
}

/**
 * Makes an old revision the chapter's text again, always as a new revision, so the text it replaces survives.
 * @param db open database
 * @param ownerId owning user
 * @param chapterId chapter id
 * @param revisionId one of the chapter's revisions
 * @throws UserError 404 when the chapter or the revision (of that chapter) does not exist
 */
export function restoreRevision(db: Database, ownerId: number, chapterId: number, revisionId: number): void {
  const chapter = chapterOf(db, ownerId, chapterId);
  const rev = chapters.revisions(db, chapter.id).find((r) => r.id === revisionId);
  if (!rev) throw new UserError('Revision not found', 404);
  chapters.update(db, chapter.id, rev.body, new Date(), false);
}

/**
 * "What was sent": the stored request body of one generation, its messages, the estimated prompt size and the usage
 * the provider reported. A request older than REQUEST_KEEP_DAYS was cleared: `cleared` is true and the body is only the stub.
 * @param db open database
 * @param generationId generation id
 * @returns the view, or null when the generation does not exist
 */
export function requestView(db: Database, generationId: number): { body: Record<string, unknown>; messages: ChatMessage[]; estimate: number; usage: Usage; cleared: boolean } | null {
  const gen = getGeneration(db, generationId);
  if (!gen) return null;
  const body = JSON.parse(gen.request_json) as Record<string, unknown>;
  const messages = Array.isArray(body.messages) ? (body.messages as ChatMessage[]) : [];
  return { body, messages, estimate: estimateTokens(messages), usage: generationUsage(db, gen), cleared: body.cleared === true };
}

/**
 * The saved connections for the settings page, with stored keys masked (opened first in hosted mode); the full key never
 * leaves the server.
 * @param db open database
 */
export function maskedConnections(db: Database): MaskedConnection[] {
  return connections.list(db).map((row) => {
    const { api_key, ...rest } = row;
    return { ...rest, maskedKey: api_key ? maskedKeyOf(row, db) : null };
  });
}

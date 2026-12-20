import type { Database } from 'bun:sqlite';
import { connections, resolveConn } from '../connections/repo';
import type { Conn, ReasoningEffort } from '../llm/client';
import { needsKeyRefusal, trialOf, trialRefusal, type TrialKind, type TrialPolicy } from '../policy/trial';
import { DEFAULT_EDITOR_PROMPT } from '../review/prompts';

/** The two model roles that have settings: the editor and the writer. */
export type Role = 'editor' | 'writer';

/** The writer prompt a fresh install starts with (spec §8.6; a test keeps it equal to the copy frozen in db.ts). */
export const DEFAULT_WRITER_PROMPT =
  "You are a novelist writing a story together with its author, chapter by chapter. Write vivid, concrete prose in the voice and tense the story has established. Keep to what the story notes and the earlier chapters establish, and follow the author's guide for each chapter.";

/** One set of model settings for a role: the global one (story_id NULL) or a story's own. */
export type ModelSettingsRow = {
  id: number;
  role: Role;
  story_id: number | null;
  connection_id: number | null;
  model: string | null;
  temperature: number;
  max_tokens: number;
  reasoning_effort: ReasoningEffort;
  context_length: number | null;
  prompt: string;
};

/** The columns an update may change. */
export type ModelSettingsPatch = Partial<Omit<ModelSettingsRow, 'id' | 'role' | 'story_id'>>;

const VALUE_COLS = ['connection_id', 'model', 'temperature', 'max_tokens', 'reasoning_effort', 'context_length', 'prompt'] as const;

/** The values a role's first global row is created with. */
const GLOBAL_DEFAULTS: Record<Role, Pick<ModelSettingsRow, 'temperature' | 'max_tokens' | 'prompt'>> = {
  editor: { temperature: 0.2, max_tokens: 8000, prompt: DEFAULT_EDITOR_PROMPT },
  writer: { temperature: 0.8, max_tokens: 24000, prompt: DEFAULT_WRITER_PROMPT },
};

/** The shape of one role's settings access (the global row, overrides and updates). */
export type ModelSettingsApi = {
  global(db: Database): ModelSettingsRow;
  override(db: Database, storyId: number): ModelSettingsRow | null;
  effective(db: Database, storyId: number): ModelSettingsRow;
  setOverride(db: Database, storyId: number, on: boolean): void;
  update(db: Database, id: number, patch: ModelSettingsPatch): void;
};

/**
 * The settings access for a role: one global row (created on first read with the role's defaults) and a story's own
 * row when it overrides.
 * @param role which model role the rows belong to
 */
export function modelSettings(role: Role): ModelSettingsApi {
  const findGlobal = (db: Database) => db.query('SELECT * FROM model_settings WHERE role = ? AND story_id IS NULL').get(role) as ModelSettingsRow | null;
  const api: ModelSettingsApi = {
    global(db) {
      const found = findGlobal(db);
      if (found) return found;
      const d = GLOBAL_DEFAULTS[role];
      db.query('INSERT INTO model_settings (role, temperature, max_tokens, prompt) VALUES (?, ?, ?, ?)').run(role, d.temperature, d.max_tokens, d.prompt);
      return findGlobal(db)!;
    },

    override(db, storyId) {
      return (db.query('SELECT * FROM model_settings WHERE role = ? AND story_id = ?').get(role, storyId) as ModelSettingsRow | null) ?? null;
    },

    effective(db, storyId) {
      return api.override(db, storyId) ?? api.global(db);
    },

    setOverride(db, storyId, on) {
      db.transaction(() => {
        if (!on) {
          db.query('DELETE FROM model_settings WHERE role = ? AND story_id = ?').run(role, storyId);
          return;
        }
        if (api.override(db, storyId)) return;
        const g = api.global(db);
        db.query(`INSERT INTO model_settings (role, story_id, ${VALUE_COLS.join(', ')}) VALUES (?, ?, ${VALUE_COLS.map(() => '?').join(', ')})`).run(role, storyId, ...VALUE_COLS.map((k) => g[k]));
      })();
    },

    update(db, id, patch) {
      const keys = VALUE_COLS.filter((k) => patch[k] !== undefined);
      if (keys.length === 0) return;
      db.query(`UPDATE model_settings SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k] as string | number | null), id);
    },
  };
  return api;
}

/** The editor's settings (unchanged behaviour). */
export const editorSettings = modelSettings('editor');
/** The writer's settings: a fresh global row starts with the default writer prompt, temperature 0.8 and 24000 tokens. */
export const writerSettings = modelSettings('writer');

/** Thrown when the model role that applies to a story has no connection or no model, so nothing can be sent. */
export class NotConfiguredError extends Error {
  /**
   * @param role the role that is not configured
   * @param storyId the story the role was needed for, or null for global work (the character builder)
   * @param overridden true when the story has its own settings (so those are the ones to fix)
   */
  constructor(
    readonly role: Role,
    readonly storyId: number | null,
    readonly overridden: boolean,
  ) {
    super(`Set a connection and model for the ${role} first`);
    this.name = 'NotConfiguredError';
  }
}

/** What a request is for: one of the free trial's kinds (the Ask, a chapter, the editor's check), or anything else. */
export type Purpose = TrialKind | 'other';

/**
 * The trial kind a request of a role may run as: the writer's 'brainstorm' and 'chapter', the editor's 'check'; null for
 * anything else (an editor's brainstorm purpose, a writer's check purpose, 'other').
 * @param role the model role
 * @param purpose what the request is for
 */
function trialKindOf(role: Role, purpose: Purpose): TrialKind | null {
  if (purpose === 'other') return null;
  if (role === 'editor') return purpose === 'check' ? 'check' : null;
  return purpose === 'check' ? null : purpose;
}

/**
 * Whether the database has no connection at all.
 * @param db open database
 */
function hasNoConnection(db: Database): boolean {
  return db.query('SELECT 1 FROM connections LIMIT 1').get() === null;
}

/**
 * Whether a role's global settings name a connection that exists.
 * @param db open database
 * @param role the model role
 */
function hasGlobalConnection(db: Database, role: Role): boolean {
  const id = modelSettings(role).global(db).connection_id;
  return id !== null && connections.get(db, id) !== null;
}

/**
 * Refuses (needsKeyRefusal) when the database has a trial policy (hosted mode) and no connection at all; does nothing
 * otherwise, so the caller throws its own "not configured" error.
 * @param db open database
 * @throws UserError 400 the needs-key sentence
 */
export function refuseWithoutKey(db: Database): void {
  if (trialOf(db) && hasNoConnection(db)) throw needsKeyRefusal();
}

/**
 * The settings and the resolved connection a role runs with for a story. When the settings have no usable connection or
 * no model and the database has a trial policy (hosted mode): a writer request for 'brainstorm' or 'chapter', or an
 * editor request for 'check', runs on the trial when both the story's effective settings of that role and its global
 * settings name no connection (or one that is gone), while that kind is left (the settings copied with the trial's
 * model, or for a check the trial's editor model, the kind's output cap and the trial's reasoning effort); a kind that
 * is running, used or spent is refused with its sentence when the account has no connection; anything else is refused
 * with the needs-key sentence when the account has no connection.
 * Otherwise (and always in local mode) it is NotConfiguredError.
 * @param role the model role
 * @param db open database
 * @param storyId story id
 * @param env environment variables, for connections whose key comes from an env var
 * @param purpose what the request is for (only the writer's 'brainstorm' and 'chapter' and the editor's 'check' can use the trial)
 * @returns the settings, the connection, and the trial kind and policy when the request runs on the trial (else null)
 * @throws NotConfiguredError when the settings have no connection (or it is gone) or no model
 * @throws UserError a trial refusal or the needs-key sentence (hosted mode only)
 * @throws LlmError when the connection's key cannot be resolved
 */
export function resolveModel(
  role: Role,
  db: Database,
  storyId: number,
  env: Record<string, string | undefined>,
  purpose: Purpose = 'other',
): { settings: ModelSettingsRow; conn: Conn; trial: { kind: TrialKind; policy: TrialPolicy } | null } {
  const settings = modelSettings(role).effective(db, storyId);
  const row = settings.connection_id === null ? null : connections.get(db, settings.connection_id);
  if (row && settings.model) return { settings, conn: resolveConn(row, env, db), trial: null };
  const policy = trialOf(db);
  const kind = trialKindOf(role, purpose);
  if (policy && kind && !row && !hasGlobalConnection(db, role)) {
    const state = policy.state()[kind];
    if (state === 'left' && policy.conn) {
      const model = kind === 'check' ? policy.editorModel : policy.model;
      const trialSettings: ModelSettingsRow = { ...settings, model, max_tokens: policy.maxTokens[kind], reasoning_effort: policy.reasoningEffort };
      return { settings: trialSettings, conn: policy.conn, trial: { kind, policy } };
    }
    if (state !== 'left' && state !== 'off' && hasNoConnection(db)) throw trialRefusal(kind, state);
  }
  refuseWithoutKey(db);
  throw new NotConfiguredError(role, storyId, settings.story_id !== null);
}

/**
 * The settings and the resolved connection of a role's global settings, for work that belongs to no story (the
 * character builder). The writer's own prompt is not part of the resolution; callers build their own messages.
 * @param role the model role
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @throws NotConfiguredError when the global settings have no connection (or it is gone) or no model
 * @throws UserError 400 the needs-key sentence, in hosted mode when the account has no connection at all
 * @throws LlmError when the connection's key cannot be resolved
 */
export function resolveGlobalModel(role: Role, db: Database, env: Record<string, string | undefined>): { settings: ModelSettingsRow; conn: Conn } {
  const settings = modelSettings(role).global(db);
  const row = settings.connection_id === null ? null : connections.get(db, settings.connection_id);
  if (!row || !settings.model) {
    refuseWithoutKey(db);
    throw new NotConfiguredError(role, null, false);
  }
  return { settings, conn: resolveConn(row, env, db) };
}

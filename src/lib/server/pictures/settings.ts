import type { Database } from 'bun:sqlite';
import { connections, resolveConn } from '../connections/repo';
import { UserError } from '../errors';
import type { Conn } from '../llm/client';
import { refuseWithoutKey } from '../models/settings';

/** The three sizes the images endpoint is asked for; the first is the default. */
export const PICTURE_SIZES = ['1024x1024', '1024x1536', '1536x1024'] as const;

/** One of the sizes the images endpoint is asked for. */
export type PictureSize = (typeof PICTURE_SIZES)[number];

/** The style a fresh install starts with; the starter portraits were made with it, and it is the author's to edit. */
export const DEFAULT_PICTURE_STYLE =
  'Painted character portrait in the style of a literary book-cover illustration: head and shoulders, three-quarter view, soft directional window light, warm muted palette of ochre, umber and cream, visible brushwork, plain softly textured background, calm composition. The subject is an adult, fully clothed. No text, no border, no watermark.';

/** The single row of picture settings: the connection and model that make pictures, the size and the style. */
export type PictureSettings = {
  connectionId: number | null;
  model: string | null;
  size: PictureSize;
  style: string;
};

/** The fields a save may change. */
export type PictureSettingsPatch = {
  connectionId?: number | null;
  model?: string | null;
  size?: PictureSize;
  style?: string;
};

/** The row shape as stored. */
type PictureSettingsRow = { connection_id: number | null; model: string | null; size: string; style: string };

/** Thrown when pictures have no connection or no model, so no request can be sent. */
export class PicturesNotConfiguredError extends Error {
  constructor() {
    super('Set a connection and model for pictures first');
    this.name = 'PicturesNotConfiguredError';
  }
}

/** The picture settings access (one row, created with the default style on first read). */
export const pictureSettings = {
  /**
   * The picture settings, creating the row with the default style on first read.
   * @param db open database
   */
  get(db: Database): PictureSettings {
    let found = db.query('SELECT connection_id, model, size, style FROM picture_settings WHERE id = 1').get() as PictureSettingsRow | null;
    if (!found) {
      db.query('INSERT INTO picture_settings (id, style) VALUES (1, ?)').run(DEFAULT_PICTURE_STYLE);
      found = db.query('SELECT connection_id, model, size, style FROM picture_settings WHERE id = 1').get() as PictureSettingsRow;
    }
    return { connectionId: found.connection_id, model: found.model, size: found.size as PictureSize, style: found.style };
  },

  /**
   * Saves the settings a patch names; the rest stay as they are.
   * @param db open database
   * @param patch the fields to change
   * @throws UserError 400 for an unknown size, a connection that does not exist, or a blank style
   */
  save(db: Database, patch: PictureSettingsPatch): void {
    pictureSettings.get(db);
    if (patch.size !== undefined && !PICTURE_SIZES.includes(patch.size)) throw new UserError('Choose one of the offered sizes.', 400, { field: 'size' });
    if (patch.connectionId !== undefined && patch.connectionId !== null && (!Number.isInteger(patch.connectionId) || !connections.get(db, patch.connectionId))) {
      throw new UserError('That connection does not exist.', 400, { field: 'connection_id' });
    }
    if (patch.style !== undefined && patch.style.trim() === '') throw new UserError('The style cannot be blank.', 400, { field: 'style' });
    const sets: string[] = [];
    const args: (string | number | null)[] = [];
    if (patch.connectionId !== undefined) {
      sets.push('connection_id = ?');
      args.push(patch.connectionId);
    }
    if (patch.model !== undefined) {
      sets.push('model = ?');
      args.push(patch.model?.trim() || null);
    }
    if (patch.size !== undefined) {
      sets.push('size = ?');
      args.push(patch.size);
    }
    if (patch.style !== undefined) {
      sets.push('style = ?');
      args.push(patch.style.trim());
    }
    if (sets.length === 0) return;
    db.query(`UPDATE picture_settings SET ${sets.join(', ')} WHERE id = 1`).run(...args);
  },
};

/**
 * The picture settings and the resolved connection they run with.
 * @param db open database
 * @param env environment variables, for a connection whose key comes from an env var
 * @throws PicturesNotConfiguredError when there is no connection (or it is gone) or no model
 * @throws UserError 400 the needs-key sentence, in hosted mode when the account has no connection at all
 * @throws LlmError when the connection's key cannot be resolved
 */
export function resolvePictureModel(db: Database, env: Record<string, string | undefined>): { settings: PictureSettings; conn: Conn } {
  const settings = pictureSettings.get(db);
  const row = settings.connectionId === null ? null : connections.get(db, settings.connectionId);
  if (!row || !settings.model) {
    refuseWithoutKey(db);
    throw new PicturesNotConfiguredError();
  }
  return { settings, conn: resolveConn(row, env, db) };
}

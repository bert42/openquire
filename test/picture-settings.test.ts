import { expect, test } from 'bun:test';
import { connections } from '../src/lib/server/connections/repo';
import { DEFAULT_PICTURE_STYLE, DEFAULT_SCENE_STYLE, PICTURE_SIZES, PicturesNotConfiguredError, pictureSettings, resolvePictureModel } from '../src/lib/server/pictures/settings';
import { testDb } from './helpers/db';

/** A saved connection to a server that is never reached here. */
function connection(db: ReturnType<typeof testDb>): number {
  return connections.save(db, { name: 'Pictures', baseUrl: 'http://127.0.0.1:9/v1', timeoutMs: 1000 });
}

test('the first read creates the row with no connection or model, the default size and the default style', () => {
  const db = testDb();
  expect(pictureSettings.get(db)).toEqual({ connectionId: null, model: null, size: '1024x1024', style: DEFAULT_PICTURE_STYLE, sceneStyle: DEFAULT_SCENE_STYLE });
  expect(PICTURE_SIZES).toEqual(['1024x1024', '1024x1536', '1536x1024']);
  expect(DEFAULT_PICTURE_STYLE).toBe(
    'Painted character portrait in the style of a literary book-cover illustration: head and shoulders, three-quarter view, soft directional window light, warm muted palette of ochre, umber and cream, visible brushwork, plain softly textured background, calm composition. The subject is an adult, fully clothed. No text, no border, no watermark.',
  );
  db.close();
});

test('save round-trips each field and leaves the rest alone', () => {
  const db = testDb();
  const id = connection(db);
  pictureSettings.save(db, { connectionId: id, model: 'image-model', size: '1024x1536', style: '  Ink and wash  ' });
  expect(pictureSettings.get(db)).toEqual({ connectionId: id, model: 'image-model', size: '1024x1536', style: 'Ink and wash', sceneStyle: DEFAULT_SCENE_STYLE });
  pictureSettings.save(db, { model: '  ', connectionId: null });
  expect(pictureSettings.get(db)).toEqual({ connectionId: null, model: null, size: '1024x1536', style: 'Ink and wash', sceneStyle: DEFAULT_SCENE_STYLE });
  db.close();
});

test('a bad size, a missing connection and a blank style are refused', () => {
  const db = testDb();
  expect(() => pictureSettings.save(db, { size: '512x512' as never })).toThrow();
  expect(() => pictureSettings.save(db, { connectionId: 999 })).toThrow();
  expect(() => pictureSettings.save(db, { style: '   ' })).toThrow();
  expect(pictureSettings.get(db)).toEqual({ connectionId: null, model: null, size: '1024x1024', style: DEFAULT_PICTURE_STYLE, sceneStyle: DEFAULT_SCENE_STYLE });
  db.close();
});

test('deleting the connection leaves the settings with no connection', () => {
  const db = testDb();
  const id = connection(db);
  pictureSettings.save(db, { connectionId: id, model: 'm' });
  connections.remove(db, id);
  expect(pictureSettings.get(db).connectionId).toBe(null);
  db.close();
});

test('resolvePictureModel needs both a connection and a model', () => {
  const db = testDb();
  expect(() => resolvePictureModel(db, {})).toThrow(PicturesNotConfiguredError);
  const id = connection(db);
  pictureSettings.save(db, { connectionId: id });
  expect(() => resolvePictureModel(db, {})).toThrow(PicturesNotConfiguredError);
  pictureSettings.save(db, { model: 'image-model' });
  const resolved = resolvePictureModel(db, {});
  expect(resolved.settings.model).toBe('image-model');
  expect(resolved.conn.baseUrl).toBe('http://127.0.0.1:9/v1');
  db.close();
});

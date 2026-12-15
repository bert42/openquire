import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { loadConfig } from '../src/lib/server/config';
import { createData } from '../src/lib/server/data';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { steps } from '../src/lib/server/review/steps';
import { stories } from '../src/lib/server/stories/repo';
import { currentText, drafts } from '../src/lib/server/workbench/drafts';
import { threads } from '../src/lib/server/workbench/threads';
import { POST as autosave } from '../src/routes/api/drafts/[id]/autosave/+server';
import { testDb } from './helpers/db';

// The route reaches the database through runtime(); point its process-wide slot at a test database instead.
const SLOT = Symbol.for('openquire.runtime');
const slot = globalThis as unknown as Record<symbol, unknown>;
let saved: unknown;
beforeAll(() => {
  saved = slot[SLOT];
});
afterAll(() => {
  slot[SLOT] = saved;
});

const STALE = 'This text was changed elsewhere. Reload the page; your typing is still in the box.';

/** A fresh database behind runtime() with one finished draft in a story of the given owner. */
function setup(owner = LOCAL_OWNER_ID): { db: Database; draftId: number } {
  const db = testDb();
  slot[SLOT] = { config: loadConfig({ OPENQUIRE_DB: ':memory:' }), data: createData(db, {}) };
  const storyId = stories.create(db, owner, { title: 'The Lighthouse', newCharacters: ['Mara'] });
  const d = drafts.create(db, threads.active(db, storyId).id, 'g');
  db.query("UPDATE drafts SET generated_text = 'The keeper lit the lamp.' WHERE id = ?").run(d.id);
  return { db, draftId: d.id };
}

/** Posts an autosave of the draft as the local owner. */
async function post(draftId: number, body: Record<string, string>): Promise<{ status: number; text: string }> {
  const request = new Request('http://localhost/api/drafts/' + draftId + '/autosave', { method: 'POST', body: new URLSearchParams(body) });
  const res = await autosave({ request, params: { id: String(draftId) }, locals: { ownerId: LOCAL_OWNER_ID } } as never);
  return { status: res.status, text: await res.text() };
}

test("someone else's draft is not found and keeps its text", async () => {
  const { db, draftId } = setup(LOCAL_OWNER_ID + 1);
  expect(await post(draftId, { field: 'text', value: 'Typed.', base: '0' })).toEqual({ status: 404, text: 'Draft not found' });
  expect(currentText(drafts.get(db, draftId)!)).toBe('The keeper lit the lamp.');
});

test('an own draft saves and answers the new base; a stale or missing base is refused', async () => {
  const { db, draftId } = setup();
  const ok = await post(draftId, { field: 'text', value: 'Typed.', base: '0' });
  expect(ok.status).toBe(200);
  expect(JSON.parse(ok.text)).toEqual({ base: `${steps.latest(db, draftId).id}.0` });
  expect(await post(draftId, { field: 'text', value: 'Typed again.', base: '0' })).toEqual({ status: 409, text: STALE });
  expect(await post(draftId, { field: 'text', value: 'Typed again.' })).toEqual({ status: 409, text: STALE });
  expect(currentText(drafts.get(db, draftId)!)).toBe('Typed.');
  expect(await post(draftId, { field: 'body', value: 'x', base: '0' })).toEqual({ status: 400, text: 'Unknown draft field: body' });
});

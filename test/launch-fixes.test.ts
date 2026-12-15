import { expect, test } from 'bun:test';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { stories } from '../src/lib/server/stories/repo';
import { useReplyAsDraft } from '../src/lib/server/plan/actions';
import { askState, proseReply } from '../src/lib/server/plan/runs';
import { accept, workbenchState } from '../src/lib/server/workbench/actions';
import { threads } from '../src/lib/server/workbench/threads';
import { testDb } from './helpers/db';

/** A story with its active thread. */
function setup() {
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'Fog' });
  return { db, storyId, thread: threads.active(db, storyId)! };
}

/** A finished draft with the given text, usage and request limit, selected on the thread. */
function finishedDraft(db: ReturnType<typeof testDb>, threadId: number, text: string, usage: object | null, maxTokens: number | null): number {
  const id = Number(db.query("INSERT INTO drafts (thread_id, version, generated_text, reasoning, guide_snapshot, usage_json) VALUES (?, 1, ?, 'thought', '', ?)").run(threadId, text, usage ? JSON.stringify(usage) : null).lastInsertRowid);
  db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json, finished_at) VALUES ('draft', ?, ?, 'done', ?, datetime('now'))").run(threadId, id, JSON.stringify(maxTokens === null ? { model: 'm' } : { model: 'm', max_tokens: maxTokens }));
  db.query('UPDATE threads SET selected_draft_id = ? WHERE id = ?').run(id, threadId);
  return id;
}

/** Expects a refusal and returns it. */
function refusal(fn: () => unknown): UserError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(UserError);
    return e as UserError;
  }
  throw new Error('expected a refusal');
}

test('a finished draft with no text that used its whole output limit says which limit', () => {
  const { db, storyId, thread } = setup();
  finishedDraft(db, thread.id, '', { promptTokens: 10, completionTokens: 8000, reasoningTokens: 8000 }, 8000);
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.draft!.empty).toEqual({ limit: 8000 });
});

test('a finished draft with no text below its limit, or with no usage, is empty with no limit named', () => {
  const a = setup();
  finishedDraft(a.db, a.thread.id, '  ', { promptTokens: 10, completionTokens: 12, reasoningTokens: 0 }, 8000);
  expect(workbenchState(a.db, LOCAL_OWNER_ID, a.storyId)!.draft!.empty).toEqual({ limit: null });
  const b = setup();
  finishedDraft(b.db, b.thread.id, '', null, null);
  expect(workbenchState(b.db, LOCAL_OWNER_ID, b.storyId)!.draft!.empty).toEqual({ limit: null });
});

test('a draft with text, or one still being written, is not called empty', () => {
  const a = setup();
  finishedDraft(a.db, a.thread.id, 'Some text.', { promptTokens: 10, completionTokens: 8000, reasoningTokens: 100 }, 8000);
  expect(workbenchState(a.db, LOCAL_OWNER_ID, a.storyId)!.draft!.empty).toBeNull();
  const b = setup();
  const id = finishedDraft(b.db, b.thread.id, '', null, 8000);
  b.db.query("UPDATE generations SET status = 'streaming', finished_at = NULL WHERE target_id = ?").run(id);
  expect(workbenchState(b.db, LOCAL_OWNER_ID, b.storyId)!.draft!.empty).toBeNull();
});

test('a draft the author emptied by hand is not blamed on the writer', () => {
  const { db, storyId, thread } = setup();
  const id = finishedDraft(db, thread.id, 'Some text.', { promptTokens: 10, completionTokens: 20, reasoningTokens: 0 }, 8000);
  db.query("UPDATE drafts SET edited_text = '' WHERE id = ?").run(id);
  const draft = workbenchState(db, LOCAL_OWNER_ID, storyId)!.draft!;
  expect(draft.text).toBe('');
  expect(draft.empty).toBeNull();
});

test('a draft with no text cannot be accepted', () => {
  const { db, storyId, thread } = setup();
  const id = finishedDraft(db, thread.id, '', null, 8000);
  const e = refusal(() => accept(db, id, undefined));
  expect(e.status).toBe(409);
  expect(e.message).toContain('empty');
  expect((db.query('SELECT COUNT(*) AS n FROM chapters WHERE story_id = ?').get(storyId) as { n: number }).n).toBe(0);
});

const PROSE = '# Chapter 4\n\n' + 'The tide came over the causeway stones in long grey folds. '.repeat(12);

/** Adds a plan run with a reply and outcome. */
function planRun(db: ReturnType<typeof testDb>, storyId: number, reply: string, outcome: string | null): void {
  db.query("INSERT INTO plan_runs (story_id, kind, count, reply, outcome, model) VALUES (?, 'next', 3, ?, ?, 'writer-x')").run(storyId, reply, outcome);
}

test('an unreadable ask whose reply is prose says so, and the prose becomes the next draft', () => {
  const { db, storyId, thread } = setup();
  planRun(db, storyId, PROSE, 'unreadable');
  expect(askState(db, storyId)).toMatchObject({ failure: 'unreadable', prose: true });
  const { draftId } = useReplyAsDraft(db, LOCAL_OWNER_ID, storyId);
  const draft = workbenchState(db, LOCAL_OWNER_ID, storyId)!.draft!;
  expect(draft.id).toBe(draftId);
  expect(draft.text).toBe(PROSE.trim());
  expect(draft.model).toBe('writer-x');
  expect(threads.get(db, thread.id)!.selected_draft_id).toBe(draftId);
  expect(() => accept(db, draftId, undefined)).not.toThrow(); // a draft with no generation row and text is finished
});

test('broken JSON, a short reply, a readable ask and a later ask are not prose to keep', () => {
  const broken = setup();
  planRun(broken.db, broken.storyId, '{"directions":[{"title":"x"' + ' '.repeat(500), 'unreadable');
  expect(proseReply(broken.db, broken.storyId)).toBeNull();
  expect(askState(broken.db, broken.storyId)).toMatchObject({ failure: 'unreadable', prose: false });
  const short = setup();
  planRun(short.db, short.storyId, 'I cannot help with that.', 'unreadable');
  expect(proseReply(short.db, short.storyId)).toBeNull();
  const later = setup();
  planRun(later.db, later.storyId, PROSE, 'unreadable');
  planRun(later.db, later.storyId, '{"directions":[]}', 'ok');
  expect(proseReply(later.db, later.storyId)).toBeNull();
  expect(refusal(() => useReplyAsDraft(later.db, LOCAL_OWNER_ID, later.storyId)).status).toBe(400);
});

test("another owner's story keeps its prose", () => {
  const { db, storyId } = setup();
  planRun(db, storyId, PROSE, 'unreadable');
  expect(refusal(() => useReplyAsDraft(db, LOCAL_OWNER_ID + 1, storyId)).status).toBe(404);
});

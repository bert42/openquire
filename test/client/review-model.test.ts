import { describe, expect, test } from 'bun:test';
import { activeFinding, cardsFor, checkView, editParagraph, marksFor, select, type Selection } from '../../src/lib/client/review-model';
import type { FindingView, ReviewState } from '../../src/lib/server/data';
import { splitText } from '../../src/lib/text/paragraphs';

/**
 * A finding on a paragraph, open and located unless told otherwise.
 * @param id its id (also its number on the screen)
 * @param paragraph the paragraph it belongs to
 * @param more fields to override
 */
function finding(id: number, paragraph: number, more: Partial<FindingView> = {}): FindingView {
  return {
    id,
    n: id,
    paragraph,
    quote: `words ${id}`,
    located: true,
    category: 'other',
    confidence: 'sure',
    title: `Finding ${id}`,
    explanation: 'Why.',
    patch: null,
    state: 'open',
    outdated: false,
    ...more,
  };
}

/**
 * The paragraphs of a text as the review state carries them.
 * @param text the whole text
 */
function paragraphsOf(text: string): { lead: string; paragraphs: { n: number; source: string; gap: string }[] } {
  const s = splitText(text);
  return { lead: s.lead, paragraphs: s.paragraphs.map((p) => ({ n: p.n, source: p.text, gap: p.gap })) };
}

describe('editParagraph', () => {
  test.each(['One.\n\nTwo.\n\nThree.', '\n\nOne.\n\n\n\nTwo.\n', 'One.\r\n\r\nTwo.\r\n', 'One.  \n\nTwo.\t\n\n\nThree.   '])(
    'an unchanged paragraph gives back the text as it was: %j',
    (text) => {
      const { lead, paragraphs } = paragraphsOf(text);
      for (const p of paragraphs) {
        const edit = editParagraph(lead, paragraphs, p.n);
        expect(edit.value).toBe(p.source);
        expect(edit.compose(edit.value)).toBe(text);
      }
    },
  );

  test('an edited paragraph keeps its gap and the gaps around it', () => {
    const { lead, paragraphs } = paragraphsOf('\nOne.\n\n\nTwo.\r\n\r\nThree.\n');
    expect(editParagraph(lead, paragraphs, 2).compose('Two, changed.')).toBe('\nOne.\n\n\nTwo, changed.\r\n\r\nThree.\n');
  });

  test('the text around is taken when the box opens', () => {
    const { lead, paragraphs } = paragraphsOf('One.\n\nTwo.');
    const edit = editParagraph(lead, paragraphs, 1);
    paragraphs[1]!.source = 'Changed later.';
    expect(edit.compose('Uno.')).toBe('Uno.\n\nTwo.');
  });

  test('an unknown paragraph starts empty', () => {
    const { lead, paragraphs } = paragraphsOf('One.');
    expect(editParagraph(lead, paragraphs, 5).value).toBe('');
  });
});

describe('select', () => {
  const none: Selection = { run: null, anchor: 0 };
  const run = (from: number, to: number, anchor = from): Selection => ({ run: { from, to }, anchor });

  test('the first click picks one paragraph, moves the anchor there and starts fresh', () => {
    expect(select(none, 4, false)).toEqual({ run: { from: 4, to: 4 }, anchor: 4, fresh: true });
  });
  test('Shift with nothing picked is a first click', () => {
    expect(select(none, 4, true)).toEqual({ run: { from: 4, to: 4 }, anchor: 4, fresh: true });
  });
  test('a click below the run grows it down', () => {
    expect(select(run(3, 4), 7, false)).toEqual({ run: { from: 3, to: 7 }, anchor: 3, fresh: false });
  });
  test('a click above the run grows it up, the anchor stays', () => {
    expect(select(run(3, 4), 1, false)).toEqual({ run: { from: 1, to: 4 }, anchor: 3, fresh: false });
  });
  test('Shift measures from the anchor, down', () => {
    expect(select(run(3, 6, 3), 4, true)).toEqual({ run: { from: 3, to: 4 }, anchor: 3, fresh: false });
  });
  test('Shift measures from the anchor, up', () => {
    expect(select(run(5, 8, 5), 2, true)).toEqual({ run: { from: 2, to: 5 }, anchor: 5, fresh: false });
  });
  test('a click on the first picked one takes it out', () => {
    expect(select(run(3, 6, 6), 3, false)).toEqual({ run: { from: 4, to: 6 }, anchor: 6, fresh: false });
  });
  test('a click on the last picked one takes it out', () => {
    expect(select(run(3, 6), 6, false)).toEqual({ run: { from: 3, to: 5 }, anchor: 3, fresh: false });
  });
  test('a click in the middle takes it out with those after it', () => {
    expect(select(run(3, 6), 5, false)).toEqual({ run: { from: 3, to: 4 }, anchor: 3, fresh: false });
  });
  test('a click on the only one clears the selection', () => {
    expect(select(run(3, 3), 3, false)).toEqual({ run: null, anchor: 3, fresh: false });
  });
  test('an anchor the shrink leaves outside the run moves to its first paragraph', () => {
    expect(select(run(3, 6, 3), 3, false)).toEqual({ run: { from: 4, to: 6 }, anchor: 4, fresh: false });
    expect(select(run(3, 6, 6), 5, false)).toEqual({ run: { from: 3, to: 4 }, anchor: 3, fresh: false });
  });
});

describe('findings', () => {
  const findings = [
    finding(1, 1),
    finding(2, 1, { located: false }),
    finding(3, 2, { outdated: true }),
    finding(4, 2, { state: 'fixed' }),
    finding(5, 2, { state: 'kept' }),
    finding(6, 3, { confidence: 'possible' }),
  ];

  test('the active finding is the opened one while it is open and not outdated', () => {
    expect(activeFinding(findings, 1)?.id).toBe(1);
    expect(activeFinding(findings, 3)).toBeNull();
    expect(activeFinding(findings, 4)).toBeNull();
    expect(activeFinding(findings, null)).toBeNull();
  });

  test('a paragraph underlines its open, located, current findings', () => {
    expect(marksFor(findings, 1, 1)).toEqual([{ id: 1, n: 1, quote: 'words 1', category: 'other', possible: false, active: true }]);
    expect(marksFor(findings, 2, null)).toEqual([]);
    expect(marksFor(findings, 3, 1)).toEqual([{ id: 6, n: 6, quote: 'words 6', category: 'other', possible: true, active: false }]);
  });

  test('the cards beside a paragraph or a run leave the kept ones out', () => {
    expect(cardsFor(findings, 2).map((f) => f.id)).toEqual([3, 4]);
    expect(cardsFor(findings, 1, 2).map((f) => f.id)).toEqual([1, 2, 3, 4]);
  });
});

describe('checkView', () => {
  type Check = NonNullable<ReviewState['check']>;
  const counts = { open: 0, fixed: 0, kept: 0, outdated: 0 };
  const check = (more: Partial<Check> = {}): Check => ({ id: 1, outcome: 'ok', generation: { id: 9, status: 'done', error: null, live: false }, stale: false, reply: null, found: 2, reasoning: '', ...more });

  test('while the editor reads: busy, reading, nothing else', () => {
    const v = checkView({ check: check({ stale: true, reasoning: 'thinking' }), findings: [], counts }, true, 'lost');
    expect(v).toEqual({ status: { text: 'the editor is reading…', tone: 'busy' }, staleNote: null, message: null, notice: 'reading', reasoning: '' });
  });

  test('never checked', () => {
    expect(checkView({ check: null, findings: [], counts }, false, null)).toEqual({ status: { text: 'not checked yet', tone: 'idle' }, staleNote: null, message: null, notice: null, reasoning: '' });
  });

  test('checked: the counts, the stale note and the reasoning', () => {
    const v = checkView({ check: check({ stale: true, reasoning: '  read it  ' }), findings: [finding(1, 1)], counts: { ...counts, open: 1, fixed: 2 } }, false, null);
    expect(v.status).toEqual({ text: 'checked · 1 open · 2 resolved', tone: 'open' });
    expect(v.staleNote).toBe('text changed since the last check');
    expect(v.reasoning).toBe('read it');
    expect(checkView({ check: check(), findings: [], counts }, false, null).status.tone).toBe('ok');
  });

  test('a check that found nothing says so; one whose findings were all dealt with does not', () => {
    expect(checkView({ check: check({ found: 0 }), findings: [], counts }, false, null).notice).toBe('none');
    expect(checkView({ check: check({ found: 2 }), findings: [], counts }, false, null).notice).toBeNull();
  });

  test('an unreadable or cut reply is the notice, and an unread check is not checked', () => {
    const v = checkView({ check: check({ outcome: 'cut', found: null }), findings: [], counts }, false, null);
    expect(v.notice).toBe('cut');
    expect(v.status.text).toBe('not checked yet');
    expect(checkView({ check: check({ outcome: 'unreadable' }), findings: [], counts }, false, null).notice).toBe('unreadable');
  });

  test('the message: a lost connection first, then the run failing, then a Stop', () => {
    const failed = check({ outcome: null, generation: { id: 9, status: 'error', error: 'The model failed.', live: false } });
    expect(checkView({ check: failed, findings: [], counts }, false, 'Lost.').message).toEqual({ text: 'Lost.', tone: 'error' });
    expect(checkView({ check: failed, findings: [], counts }, false, null).message).toEqual({ text: 'The model failed.', tone: 'error' });
    const stopped = check({ outcome: null, generation: { id: 9, status: 'aborted', error: null, live: false } });
    expect(checkView({ check: stopped, findings: [], counts }, false, null).message).toEqual({ text: 'Stopped before the editor finished.', tone: 'muted' });
    expect(checkView({ check: check(), findings: [], counts }, false, null).message).toBeNull();
  });
});

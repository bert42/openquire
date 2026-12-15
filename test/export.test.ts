import { expect, test } from 'bun:test';
import { chapterHeading, dressBody, renderStoryHtml } from '../src/lib/server/export/html';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { testDb } from './helpers/db';

function setup() {
  const db = testDb();
  const id = stories.create(db, 1, { title: 'My Tale: Part 1!', newCharacters: ['Mara'] });
  return { db, id, story: () => stories.get(db, 1, id)! };
}

test('toc and sections in storyline order with anchors', () => {
  const { db, id, story } = setup();
  chapters.add(db, id, '# Alpha\n\nFirst.', 'imported');
  chapters.add(db, id, '# Beta\n\nSecond.', 'generated');
  const html = renderStoryHtml(story(), chapters.list(db, id));
  expect(html).toContain('<nav class="toc" aria-label="Contents"><div class="toc-label">Contents</div><ol><li><a href="#ch-1">Alpha</a></li><li><a href="#ch-2">Beta</a></li></ol></nav>');
  expect(html).toContain('<section id="ch-1"><h2>Alpha</h2>');
  expect(html.indexOf('id="ch-1"')).toBeLessThan(html.indexOf('id="ch-2"'));
});

test('header shows kicker, byline and lede only when set', () => {
  const { db, id, story } = setup();
  expect(renderStoryHtml(story(), [])).not.toContain('class="kicker"');
  stories.update(db, 1, id, { kicker: 'A KICK', byline: 'by me', lede: 'Once.' });
  const html = renderStoryHtml(story(), []);
  expect(html).toContain('<div class="kicker">A KICK</div>');
  expect(html).toContain('class="byline">by me');
  expect(html).toContain('class="lede">Once.');
});

test('leading heading not duplicated', () => {
  const { db, id, story } = setup();
  chapters.add(db, id, '# Chapter One\n\nText', 'imported');
  const html = renderStoryHtml(story(), chapters.list(db, id));
  const section = html.slice(html.indexOf('<section'), html.indexOf('</section>'));
  expect(section.split('Chapter One').length - 1).toBe(1);
});

test('no script, raw html escaped, title escaped', () => {
  const { db, id, story } = setup();
  stories.update(db, 1, id, { title: 'A <b>', byline: '<i>x</i>' });
  chapters.add(db, id, 'Hi <script>x</script> [l](javascript:alert(1))', 'imported');
  const html = renderStoryHtml(story(), chapters.list(db, id));
  expect(html).not.toContain('<script');
  expect(html).not.toContain('javascript:');
  expect(html).toContain('&lt;script&gt;');
  expect(html).toContain('A &lt;b&gt;');
  expect(html).toContain('&lt;i&gt;x&lt;/i&gt;');
});

test('notes and idea pad never appear', () => {
  const { db, id, story } = setup();
  stories.update(db, 1, id, { notes: 'SECRET-NOTE', idea_pad: 'SECRET-IDEA' });
  chapters.add(db, id, '# C\n\nbody', 'imported');
  const html = renderStoryHtml(story(), chapters.list(db, id));
  expect(html).not.toContain('SECRET');
});

test('deleted chapters are excluded', () => {
  const { db, id, story } = setup();
  chapters.add(db, id, '# Keep\n\na', 'imported');
  const gone = chapters.add(db, id, '# Gone\n\nb', 'imported');
  chapters.remove(db, gone.id);
  const html = renderStoryHtml(story(), chapters.list(db, id));
  expect(html).toContain('Keep');
  expect(html).not.toContain('Gone');
});

test('headings inside a chapter body are demoted below the chapter h2', () => {
  const { db, id, story } = setup();
  chapters.add(db, id, '# Chapter One\n\nText\n\n# Part A\n\n## Scene\n\n### Beat\n\n##### Deep\n\n\`<h1>\` stays', 'imported');
  const html = renderStoryHtml(story(), chapters.list(db, id));
  const section = html.slice(html.indexOf('<section'), html.indexOf('</section>'));
  expect(section).toContain('<h2>Chapter One</h2>');
  expect(section).toContain('<h3>Part A</h3>');
  expect(section).toContain('<h4>Scene</h4>');
  expect(section).toContain('<h5>Beat</h5>');
  expect(section).toContain('<h6>Deep</h6>');
  expect(section).not.toContain('<h1');
  expect(section).toContain('&lt;h1&gt;');
});

test('a story of one chapter has no contents list, and an empty story no closing ornament', () => {
  const { db, id, story } = setup();
  expect(renderStoryHtml(story(), [])).not.toContain('class="close"');
  chapters.add(db, id, '# Alpha\n\nFirst.', 'imported');
  const html = renderStoryHtml(story(), chapters.list(db, id));
  expect(html).not.toContain('<nav class="toc"');
  expect(html).toContain('<div class="close"><span aria-hidden="true">— • —</span><div class="tag">Written with <a href="https://openquire.ai/">OpenQuire</a></div></div>');
});

test('each chapter opens with a drop-cap paragraph, and a rule becomes a scene-break ornament', () => {
  const { db, id, story } = setup();
  chapters.add(db, id, '# Alpha\n\nFirst.\n\nSecond.\n\n---\n\nThird.', 'imported');
  chapters.add(db, id, '# Beta\n\nOther.', 'imported');
  const html = renderStoryHtml(story(), chapters.list(db, id));
  expect(html.split('<p class="first">').length - 1).toBe(2); // one per chapter, not one per paragraph
  expect(html).toContain('<p class="first">First.</p>');
  expect(html).toContain('<p>Second.</p>');
  expect(html).not.toContain('<hr');
  expect(html).toContain('<div class="break" role="separator">— • —</div>');
});

test('dressBody leaves a body with no paragraph or rule as it is', () => {
  expect(dressBody('<h3>Only a heading</h3>')).toBe('<h3>Only a heading</h3>');
  expect(dressBody('<p>a</p><hr /><p>b</p>')).toBe('<p class="first">a</p><div class="break" role="separator">— • —</div><p>b</p>');
});

test('a title that starts with its own number is set as a label over the title', () => {
  expect(chapterHeading('Chapter 3 · The First Storm')).toBe('<h2><span class="ch-no">Chapter 3</span> The First Storm</h2>');
  expect(chapterHeading('Chapter Two: Rain')).toBe('<h2><span class="ch-no">Chapter Two</span> Rain</h2>');
  expect(chapterHeading('chapter 4 — <b>')).toBe('<h2><span class="ch-no">chapter 4</span> &lt;b&gt;</h2>');
  expect(chapterHeading('Chapter One')).toBe('<h2>Chapter One</h2>');
  expect(chapterHeading('The Standing Order')).toBe('<h2>The Standing Order</h2>');
  expect(chapterHeading('Chapterhouse · Dawn')).toBe('<h2>Chapterhouse · Dawn</h2>');
});

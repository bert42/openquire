import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IMAGE_NAME_PATTERN, openBlog, parseFrontMatter, parsePost, readingMinutes, SLUG_PATTERN, todayUtc } from '../src/lib/server/hosted/blog';
import { renderMarkdown } from '../src/lib/server/markdown';

/** A post file's text with the given front matter lines and body. */
function postText(meta: Record<string, string>, body = 'Hello there.'): string {
  return ['---', ...Object.entries(meta).map(([k, v]) => `${k}: ${v}`), '---', '', body].join('\n');
}

const GOOD = { title: 'Keeping a cast straight', description: 'How to keep thirty chapters consistent.', date: '2026-12-01' };

/** A blog folder in a fresh temp directory with the given files (name to text), and an images/ folder. */
function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'oq-blog-'));
  mkdirSync(join(dir, 'images'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

/** A clock fixed at a UTC date. */
const at = (iso: string) => () => new Date(`${iso}T12:00:00Z`);

test('front matter: key: value lines between --- lines, quotes stripped, unknown keys kept, CRLF accepted', () => {
  const r = parseFrontMatter('---\r\ntitle: "A: title"\r\ndescription: \'Short\'\r\n\r\nextra: x\r\n---\r\nBody line\r\n');
  expect(r).toEqual({ meta: { title: 'A: title', description: 'Short', extra: 'x' }, body: 'Body line\n' });
  expect(parseFrontMatter('No front matter')).toEqual({ error: 'it does not start with a --- line' });
  expect(parseFrontMatter('---\ntitle: x\n')).toEqual({ error: 'the front matter has no closing --- line' });
  expect(parseFrontMatter('---\ntitle x\n---\n')).toEqual({ error: 'front matter line 1 is not "key: value"' });
});

test('a post needs title, description and a real date; updated, image and icon are checked when given', () => {
  const p = parsePost('cast', postText({ ...GOOD, updated: '2026-12-10', image: 'cast.png' }, 'One ![The cast](images/cast.png) [next](/blog/other)'));
  if ('error' in p) throw new Error(p.error);
  expect(p).toMatchObject({ slug: 'cast', title: GOOD.title, description: GOOD.description, date: '2026-12-01', updated: '2026-12-10', image: 'cast.png', icon: null, minutes: 1 });
  expect(parsePost('cast', postText({ ...GOOD, icon: 'list-checks' }))).toMatchObject({ icon: 'list-checks' });
  expect(parsePost('x', postText({ ...GOOD, icon: '<svg>' }))).toEqual({ error: 'icon is not an icon name (got "<svg>")' });
  expect(p.html).toContain('<img src="/blog/images/cast.png" alt="The cast" loading="lazy">');
  expect(p.html).toContain('<a href="/blog/other">next</a>');
  expect(parsePost('x', postText({ description: 'd', date: '2026-12-01' }))).toEqual({ error: 'title is missing' });
  expect(parsePost('x', postText({ title: 't', date: '2026-12-01' }))).toEqual({ error: 'description is missing' });
  expect(parsePost('x', postText({ title: 't', description: 'd' }))).toEqual({ error: 'date is missing' });
  expect(parsePost('x', postText({ ...GOOD, date: '2026-02-30' }))).toEqual({ error: 'date is not a YYYY-MM-DD date (got "2026-02-30")' });
  expect(parsePost('x', postText({ ...GOOD, date: '1 Dec 2026' }))).toEqual({ error: 'date is not a YYYY-MM-DD date (got "1 Dec 2026")' });
  expect(parsePost('x', postText({ ...GOOD, updated: 'soon' }))).toEqual({ error: 'updated is not a YYYY-MM-DD date (got "soon")' });
  expect(parsePost('x', postText({ ...GOOD, image: '../secret.png' }))).toEqual({ error: 'image is not a picture file name in images/ (got "../secret.png")' });
});

test('an image outside images/ or with an unsafe address is not rewritten; story text keeps its own image rule', () => {
  const p = parsePost('x', postText(GOOD, '![a](images/../../etc.png) ![b](https://example.org/b.png) ![c](javascript:alert(1))'));
  if ('error' in p) throw new Error(p.error);
  expect(p.html).not.toContain('etc.png');
  expect(p.html).toContain('<img src="https://example.org/b.png" alt="b" loading="lazy">');
  expect(p.html).not.toContain('javascript');
  expect(renderMarkdown('![a](images/a.png)')).toBe('<p><img src="images/a.png" alt="a"></p>\n');
});

test('reading time is words / 220, at least one minute', () => {
  expect(readingMinutes('')).toBe(1);
  expect(readingMinutes('word '.repeat(100))).toBe(1);
  expect(readingMinutes('word '.repeat(660))).toBe(3);
  expect(readingMinutes('word '.repeat(700))).toBe(3);
  expect(readingMinutes('<p>' + 'word '.repeat(1100) + '</p>')).toBe(5);
});

test('slug and image name rules', () => {
  for (const ok of ['a', 'keeping-a-cast', 'v2-notes']) expect(SLUG_PATTERN.test(ok)).toBe(true);
  for (const bad of ['', 'A', 'a--b', '-a', 'a-', 'a_b', 'a.b', '../a']) expect(SLUG_PATTERN.test(bad)).toBe(false);
  for (const ok of ['a.png', 'cast-1.jpg', 'x.jpeg', 'w.webp', 'a.b_c.png']) expect(IMAGE_NAME_PATTERN.test(ok)).toBe(true);
  for (const bad of ['.png', '..png', 'A.png', 'a.gif', 'a.svg', '../a.png', 'a/b.png', 'a.png/x', 'a.PNG', '%2e.png']) expect(IMAGE_NAME_PATTERN.test(bad)).toBe(false);
});

test('todayUtc is the UTC date', () => {
  expect(todayUtc(new Date('2026-12-15T23:30:00-05:00'))).toBe('2026-12-16');
});

test('the blog lists valid posts newest first, hides future ones until their day, and skips bad files with one warning', () => {
  const dir = folder({
    'older.md': postText({ ...GOOD, title: 'Older', date: '2026-11-01' }),
    'newer.md': postText({ ...GOOD, title: 'Newer', date: '2026-12-01' }),
    'later.md': postText({ ...GOOD, title: 'Later', date: '2026-12-20' }),
    'broken.md': postText({ title: 'No date', description: 'd' }),
    'Bad_Name.md': postText(GOOD),
    'notes.txt': 'not a post',
  });
  const warnings: string[] = [];
  let now = at('2026-12-15');
  const blog = openBlog(dir, { now: () => now(), warn: (m) => warnings.push(m) });
  expect(blog.posts().map((p) => p.slug)).toEqual(['newer', 'older']);
  expect(blog.post('later')).toBeNull();
  expect(blog.post('broken')).toBeNull();
  expect(blog.post('newer')?.title).toBe('Newer');
  expect(warnings).toEqual([`Blog post ${join(dir, 'broken.md')} skipped: date is missing`]);
  // asking again warns no more
  blog.posts();
  blog.post('broken');
  expect(warnings).toHaveLength(1);
  // on its day the future post shows
  now = at('2026-12-20');
  expect(blog.posts().map((p) => p.slug)).toEqual(['later', 'newer', 'older']);
  expect(blog.others('newer').map((p) => p.slug)).toEqual(['later', 'older']);
});

test('a changed, added or removed file shows on the next request without a restart; a bad file warns again only when it changes', () => {
  const dir = folder({ 'one.md': postText({ ...GOOD, title: 'One' }), 'bad.md': 'nothing' });
  const warnings: string[] = [];
  const blog = openBlog(dir, { now: at('2026-12-15'), warn: (m) => warnings.push(m) });
  expect(blog.posts().map((p) => p.title)).toEqual(['One']);
  writeFileSync(join(dir, 'one.md'), postText({ ...GOOD, title: 'One, again' }));
  // a same-size rewrite within the same second is told apart by its mtime
  utimesSync(join(dir, 'one.md'), new Date('2026-12-14T00:00:00Z'), new Date('2026-12-14T00:00:00Z'));
  writeFileSync(join(dir, 'two.md'), postText({ ...GOOD, title: 'Two', date: '2026-12-02' }));
  expect(blog.posts().map((p) => p.title)).toEqual(['Two', 'One, again']);
  expect(warnings).toHaveLength(1);
  writeFileSync(join(dir, 'bad.md'), 'still nothing');
  blog.posts();
  expect(warnings).toHaveLength(2);
  Bun.spawnSync(['rm', join(dir, 'two.md')]);
  expect(blog.posts().map((p) => p.title)).toEqual(['One, again']);
});

test('others: up to three other visible posts, newest first', () => {
  const files: Record<string, string> = {};
  for (let i = 1; i <= 5; i++) files[`p${i}.md`] = postText({ ...GOOD, date: `2026-12-0${i}` });
  const blog = openBlog(folder(files), { now: at('2026-12-15'), warn: () => {} });
  expect(blog.others('p5').map((p) => p.slug)).toEqual(['p4', 'p3', 'p2']);
  expect(blog.others('p3').map((p) => p.slug)).toEqual(['p5', 'p4', 'p2']);
});

test('images: only names that pass the rule, only files inside images/, with their content type', () => {
  const dir = folder({});
  writeFileSync(join(dir, 'images', 'cast.png'), 'png');
  writeFileSync(join(dir, 'images', 'photo.jpg'), 'jpg');
  writeFileSync(join(dir, 'images', 'w.webp'), 'webp');
  writeFileSync(join(dir, 'secret.png'), 'secret');
  symlinkSync(join(dir, 'secret.png'), join(dir, 'images', 'link.png'));
  mkdirSync(join(dir, 'images', 'sub.png'));
  const blog = openBlog(dir, { warn: () => {} });
  expect(blog.image('cast.png')).toEqual({ path: realpathSync(join(dir, 'images', 'cast.png')), type: 'image/png' });
  expect(blog.image('photo.jpg')?.type).toBe('image/jpeg');
  expect(blog.image('w.webp')?.type).toBe('image/webp');
  for (const bad of ['missing.png', '../secret.png', '..%2fsecret.png', 'link.png', 'sub.png', 'cast.PNG', '']) expect(blog.image(bad)).toBeNull();
});

test('a folder that cannot be read gives no posts and no images, with a warning, and does not throw', () => {
  const warnings: string[] = [];
  const blog = openBlog(join(tmpdir(), 'oq-blog-does-not-exist'), { warn: (m) => warnings.push(m) });
  expect(blog.posts()).toEqual([]);
  expect(blog.post('x')).toBeNull();
  expect(blog.image('a.png')).toBeNull();
  expect(warnings.length).toBe(1);
});

test("an author's note in an HTML comment is not shown", () => {
  const post = parsePost('a', postText(GOOD, 'Before.\n\n<!-- NOTE: fill this\nin later -->\n\nAfter.'));
  if ('error' in post) throw new Error(post.error);
  expect(post.html).toContain('Before.');
  expect(post.html).toContain('After.');
  expect(post.html).not.toContain('NOTE');
  expect(post.html).not.toContain('--');
});

test('the blog has posts only when one is visible today', () => {
  const dir = folder({ 'later.md': postText({ ...GOOD, date: '2026-12-20' }) });
  expect(openBlog(dir, { now: at('2026-12-19'), warn: () => {} }).posts().length).toBe(0);
  expect(openBlog(dir, { now: at('2026-12-20'), warn: () => {} }).posts().length).toBe(1);
});

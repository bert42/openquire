import type { Database } from 'bun:sqlite';
import { parseBanned } from '#lib/text/banned';
import { storedCircle, storedFacts, storedThemes } from '#lib/text/story-map';
import { stories } from '../stories/repo';
import { chapters } from '../storyline/repo';
import { renderStoryHtml, slugOf } from './html';
import type { ZipFile } from './zip';

/** A picture's file extension by its type. */
const EXTENSION: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/**
 * The file-name part for a title or name: its slug, or `untitled` when it is blank.
 * @param title the story's title or the character's name
 */
function nameOf(title: string): string {
  return title.trim() ? slugOf(title) : 'untitled';
}

/**
 * Text as a file's bytes (UTF-8).
 * @param text the text
 */
function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/**
 * Every file of an owner's download: stories/<n>-<slug>.html and .json (and .png/.jpg/.webp, the story's kept picture),
 * characters.json, characters/<id>-<slug>.<ext> and characters/<id>-<slug>-gallery/<pictureId>.<ext> (the gallery's view
 * pictures; thumbs are not exported). `<n>` is a story's 1-based place in creation order, so every name is distinct and
 * made only of a-z, 0-9, `-` and `.` whatever the title holds. A story's JSON holds its title, premise, notes, banned phrases (a list), chapters
 * (title, body, summary (blank when none) and map (the chapter's story-map facts object, or null), in order, trashed ones left out),
 * mapCircle (the story map's Circle as stored: `{ center, people: [{ name, bond, side, words }] }`, or null), mapThemes (the story map's themes as `{ name, from, to }` in current chapter numbers, unbroken live runs only), planned chapters
 * (title and beats) and the file name of its kept picture, or null; characters.json holds each character's own fields by name (id, name, personality, voice, looks,
 * tags, created_at, updated_at; no owner or internal columns, no picture bytes) with the name of its picture file, or
 * null, and `gallery` listing its gallery picture files in id order (empty when none); a character with a portrait gets
 * that file.
 * @param db the owner's open database
 * @param ownerId whose stories and characters
 */
export function everything(db: Database, ownerId: number): ZipFile[] {
  const files: ZipFile[] = [];
  const owned = stories.list(db, ownerId).sort((a, b) => a.id - b.id);
  owned.forEach((story, i) => {
    const base = `stories/${i + 1}-${nameOf(story.title)}`;
    const live = chapters.list(db, story.id);
    const planned = db.query('SELECT title, beats FROM plan_chapters WHERE story_id = ? ORDER BY position, id').all(story.id) as { title: string; beats: string }[];
    files.push({ name: `${base}.html`, data: utf8(renderStoryHtml(story, live)) });
    let picture: string | null = null;
    const kept = db.query('SELECT mime, bytes FROM story_pictures WHERE story_id = ?').get(story.id) as { mime: string; bytes: Uint8Array } | null;
    if (kept) {
      picture = `${base}.${EXTENSION[kept.mime] ?? 'bin'}`;
      files.push({ name: picture, data: new Uint8Array(kept.bytes) });
    }
    const liveIndex = new Map(live.map((c, i) => [c.id, i]));
    const mapThemes = storedThemes(story.map_themes).flatMap((theme) => {
      const from = liveIndex.get(theme.fromId);
      const to = liveIndex.get(theme.toId);
      if (from === undefined || to === undefined || from >= to) return [];
      return [{ name: theme.name, from: live[from]!.position, to: live[to]!.position }];
    });
    const json = {
      title: story.title,
      premise: story.premise,
      notes: story.notes,
      bannedPhrases: parseBanned(story.banned_phrases),
      chapters: live.map((c) => ({ title: c.title, body: c.body, summary: c.summary, map: storedFacts(c.map_facts) })),
      mapThemes,
      mapCircle: storedCircle(story.map_people),
      plannedChapters: planned.map((p) => ({ title: p.title, beats: p.beats })),
      picture,
    };
    files.push({ name: `${base}.json`, data: utf8(JSON.stringify(json, null, 2)) });
  });
  const rows = db
    .query(
      'SELECT c.id, c.name, c.personality, c.voice, c.looks, c.tags, c.created_at, c.updated_at, p.mime AS picture_mime FROM characters c LEFT JOIN character_pictures p ON p.character_id = c.id WHERE c.owner_id = ? ORDER BY c.id',
    )
    .all(ownerId) as { id: number; name: string; personality: string; voice: string; looks: string; tags: string; created_at: string; updated_at: string; picture_mime: string | null }[];
  const pictures: ZipFile[] = [];
  const list = rows.map(({ picture_mime: mime, ...c }) => {
    let tags: unknown = c.tags;
    try {
      tags = JSON.parse(c.tags);
    } catch {
      // an unreadable tag list is given as stored
    }
    const base = `characters/${c.id}-${nameOf(c.name)}`;
    let picture: string | null = null;
    if (mime) {
      picture = `${base}.${EXTENSION[mime] ?? 'bin'}`;
      const row = db.query('SELECT bytes FROM character_pictures WHERE character_id = ?').get(c.id) as { bytes: Uint8Array };
      pictures.push({ name: picture, data: new Uint8Array(row.bytes) });
    }
    const gallery = (
      db.query('SELECT id, mime, bytes FROM character_gallery WHERE character_id = ? ORDER BY id').all(c.id) as { id: number; mime: string; bytes: Uint8Array }[]
    ).map((g) => {
      const file = `${base}-gallery/${g.id}.${EXTENSION[g.mime] ?? 'bin'}`;
      pictures.push({ name: file, data: new Uint8Array(g.bytes) });
      return file;
    });
    return { ...c, tags, picture, gallery };
  });
  files.push({ name: 'characters.json', data: utf8(JSON.stringify(list, null, 2)) }, ...pictures);
  return files;
}

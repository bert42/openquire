import type { Page } from '@playwright/test';
import { deflateSync } from 'node:zlib';

// Seeded values the Playwright tests need. Plain constants only: the tests run under Node and cannot import seed.ts.

/**
 * Opens the Chapters tab of the story page's right panel (the storyline is hidden while Ideas is open).
 * @param page the page, on a story page
 */
export async function openChapters(page: Page): Promise<void> {
  await page.locator('[data-panel] [data-tab="chapters"]').click();
}

/** The seeded story's notes (tests that change them put them back). */
export const STORY_NOTES = 'The keeper vanished in the autumn storms. Mara keeps the ledger.';

/** The editor prompt a fresh database starts with (mirrors DEFAULT_EDITOR_PROMPT; tests that change the global one put this back). */
export const DEFAULT_EDITOR_PROMPT =
  "You are the story's editor: a careful reader working with the author. You read closely and remember what the text has already established. You report inconsistencies, not matters of taste, and you never rewrite more than is needed. When you are unsure, or something could be deliberate, you still report it and say so briefly: the author decides.";

/** The writer prompt a fresh database starts with (mirrors DEFAULT_WRITER_PROMPT in src/lib/server/models/settings.ts). */
export const DEFAULT_WRITER_PROMPT =
  "You are a novelist writing a story together with its author, chapter by chapter. Write vivid, concrete prose in the voice and tense the story has established. Keep to what the story notes and the earlier chapters establish, and follow the author's guide for each chapter.";

/** The seeded story's idea pad (tests that change it put it back). */
export const IDEA_PAD = 'What if the missing page was never cut, only never written?';

/**
 * The request stored with the generation that wrote the seeded third chapter, as "What was sent" shows it. The user
 * message carries markup, which the page must show as text.
 */
export const SEEDED_REQUEST = {
  model: 'mock-large',
  messages: [
    { role: 'system', content: 'You are Mara Quill, co-writing The Lighthouse Ledger.' },
    { role: 'user', content: 'Write the next chapter.\n<b>Keep</b> it short.' },
  ],
  temperature: 0.8,
  max_tokens: 4000,
  reasoning_effort: 'low',
  stream: true,
};

/** The global editor e2e/seed.ts sets: the mock connection with this model (tests that change it put it back). */
export const SEEDED_EDITOR = { model: 'mock-editor', contextLength: 32000 };

/** Title of the third seeded story, with notes in the caps shape, for the notes suggestions screen. */
export const NOTES_STORY_TITLE = 'The Tide Table';

/** The notes story's chapter titles, in storyline order. */
export const NOTES_CHAPTER_TITLES = ['Chapter One · Slack Water', 'Chapter Two · The Tally'];

/** Title of the seeded review story, whose active thread holds REVIEW_DRAFT, finished. */
export const REVIEW_STORY_TITLE = 'The Signal Lamp';

/**
 * The review story's draft of its fourth chapter: six paragraphs with a bound-hands contradiction (3), a "three of
 * them" miscount (4), a modern-slang line (5) and an oil-can line (6), which the mock editor's findings point at.
 */
export const REVIEW_DRAFT_PARAGRAPHS = [
  'The storm had not let up by midnight. Ewan sat on the bench in the lamp room, his hands bound behind him with tarred cord.',
  'Two men had come up the stair with him. They stood by the door and said nothing, their coats dripping on the boards.',
  'Ewan reached up and wiped the salt from his eyes. He watched the lamp turn and counted the seconds between flashes.',
  'All three of them were watching him now, waiting for the light to fail.',
  '"Okay, guys, chill," Ewan said. "It\'s not like the lamp is going anywhere."',
  'On the shelf the oil can stood full, though he had emptied the last of it into the reservoir an hour ago.',
];

/** REVIEW_DRAFT_PARAGRAPHS as one text. */
export const REVIEW_DRAFT = REVIEW_DRAFT_PARAGRAPHS.join('\n\n');

/**
 * What the mock editor (model mock-editor) finds in REVIEW_DRAFT, in reply order: one finding per category; the first
 * has a patch; the count finding is a 'possible' one; the voice finding's title and patch carry markup the page must show as text; the continuity finding's
 * quote is not in the text.
 */
export const EDITOR_FINDINGS = [
  {
    paragraph: 3,
    quote: 'Ewan reached up and wiped the salt from his eyes.',
    category: 'physical_state',
    title: 'His hands are bound',
    explanation: 'Paragraph 1 has his hands tied behind him, so he cannot reach up.',
    patch: 'Ewan bent his head to his shoulder and wiped the salt from his eyes.',
  },
  {
    paragraph: 4,
    quote: 'All three of them',
    category: 'count',
    confidence: 'possible',
    title: 'Two men, not three',
    explanation: 'Only two men came up the stair with him.',
    patch: null,
  },
  {
    paragraph: 5,
    quote: '"Okay, guys, chill," Ewan said.',
    category: 'voice',
    title: '<script>alert(1)</script>',
    explanation: 'Modern slang breaks the voice of the story.',
    patch: '"Easy now," Ewan said. [x](javascript:alert(1))',
  },
  {
    paragraph: 6,
    quote: 'the oil can was half empty',
    category: 'continuity',
    title: 'The oil can was emptied',
    explanation: 'Chapter Three has him pour the last of the oil into the reservoir.',
    patch: null,
  },
];

/** The mock provider's model ids as the model lists show them (alphabetical, case ignored). */
export const MOCK_MODEL_IDS = ['Mock-Alpha', 'mock-editor', 'mock-editor-fenced', 'mock-editor-garbage', 'mock-editor-none', 'mock-editor-slow', 'mock-large', 'mock-small'];

/** What the mock writer answers to a rewrite request (two paragraphs). */
export const REWRITE_REPLY = 'The boots came down the iron stair, four pairs, unhurried.\n\nNobody spoke.';

/** The ids e2e/seed.ts made (see SeedIds in seed.ts). */
export type SeedIdsShape = {
  storyId: number;
  notesStoryId: number;
  emptyStoryId: number;
  archivedThreadId: number;
  generationId: number;
  /** A finished generation whose stored request was cleared (the stub), pointing at no draft. */
  clearedGenerationId: number;
  connectionId: number;
  reviewStoryId: number;
  reviewDraftId: number;
};

/**
 * The ids e2e/seed.ts made, handed to Playwright by e2e/run.ts.
 * @returns the seeded ids (see SeedIds in seed.ts)
 */
export function seedIds(): SeedIdsShape {
  const text = process.env.OPENQUIRE_E2E_SEED;
  if (!text) throw new Error('OPENQUIRE_E2E_SEED is not set: run the e2e suite through e2e/run.ts');
  return JSON.parse(text);
}

/** The seeded story's chapter titles, in storyline order; the third was accepted through the engine. */
export const CHAPTER_TITLES = ['Chapter One · Low Tide', 'Chapter Two · The Missing Page', 'Chapter Three · High Water'];

/**
 * The notes shape the notes suggestions tests run against: two caps headings, three lines each, invented. Tests that
 * change the seeded story's notes put this back.
 */
export const NOTES_SHAPE = `SETTING

- the lighthouse stands at the causeway end
- the lamp is lit
- the ledger is kept

PEOPLE

- Mara: the keeper
- the keeper is gone
- the tide is high
`;

/**
 * What the mock editor (model mock-notes-reply) proposes for NOTES_SHAPE, in reply order: one replace, one add under an
 * existing heading and one remove.
 */
export const NOTES_REPLY = [
  { op: 'add', section: 'SETTING', old: '', new: '- the causeway is under water at high tide', reason: 'The tide covers it.' },
  { op: 'replace', section: 'PEOPLE', old: '- Mara: the keeper', new: '- Mara: the keeper of the light', reason: 'She keeps the light now.' },
  { op: 'remove', section: 'PEOPLE', old: '- the tide is high', reason: 'The tide belongs in setting, not with the people.' },
  { op: 'replace', section: 'SETTING', old: '- the lamp is lit by hand', new: '- the lamp is lit by hand and tended', reason: 'The lamp needs tending.' },
  { op: 'add', section: 'SOUNDS', old: '', new: '- the gulls cry over the water', reason: 'The gulls are new.' },
];

/** Title of the cast suggestions story (e2e/seed.ts addCastStory): Mara Quill (shared with two other stories) and Ivo Brand. */
export const CAST_STORY_TITLE = 'The Bell Rope';

/** The cast story's chapters, in position order. */
/** Filler that makes each cast chapter long enough (about 300 tokens) for a test to choose an editor context one chapter fits and two do not. */
const CAST_FILLER = '\n\n' + 'The tide kept its own count against the harbour wall. '.repeat(22).trim();
export const CAST_CHAPTERS = [
  '# Chapter One · The Bell\n\nIvo shouted up the tower stair, loud as ever, and Mara rang the bell to drown him out.' + CAST_FILLER,
  '# Chapter Two · The Rope\n\nThe bell rope ran through her hands in the gale and burnt her palm. Afterwards Ivo spoke only in whispers.' + CAST_FILLER,
];

/**
 * The cast story's members' four texts (story is "In this story"); Mara's holds {{char}}, which the cast is shown with
 * filled ("Mara Quill", the first member). Tests that change them put these back.
 */
export const CAST_TEXTS = {
  mara: { personality: 'Calm and exact; she counts everything twice.', looks: 'Tall, with grey eyes.', voice: 'Low and slow.', story: '{{char}} keeps the bell rope dry.' },
  ivo: { personality: 'Restless and quick to laugh.', looks: 'Short and broad.', voice: 'Loud. Quick.', story: '' },
};

/**
 * What the mock editor proposes for the cast story, in reply order: Mara's Looks (add), her In this story (a replace
 * quoting the filled name, under another case and spacing of her name), her Voice (replace); Ivo's Voice (remove) and
 * his Personality (a replace whose passage is not there); and one for someone not in the cast (dropped).
 */
export const CAST_REPLY = [
  { character: 'Mara Quill', field: 'looks', op: 'add', new: 'A rope burn across her right palm.', reason: 'The bell rope burnt her hand in the gale.', chapter: 2 },
  {
    character: '  mara   QUILL ',
    field: 'story',
    op: 'replace',
    old: 'Mara Quill keeps the bell rope dry.',
    new: 'Mara Quill keeps the bell rope dry and rings the bell alone.',
    reason: 'Ivo no longer helps with the bell.',
    chapter: 2,
  },
  { character: 'Mara Quill', field: 'voice', op: 'replace', old: 'Low and slow.', new: 'Low and slow, hoarse since the gale.', reason: 'She shouted into the gale.', chapter: 2 },
  { character: 'Ivo Brand', field: 'voice', op: 'remove', old: 'Loud.', reason: 'He speaks only in whispers now.', chapter: 2 },
  { character: 'Ivo Brand', field: 'personality', op: 'replace', old: 'Reckless and loud.', new: 'Careful.', reason: 'The gale frightened him.', chapter: 1 },
  { character: 'The Keeper', field: 'personality', op: 'add', new: 'Gone.', reason: 'Not in the cast.', chapter: 1 },
];

/**
 * The people the mock editor finds in the cast story under the model mock-editor-people (with no changes to the cast):
 * someone new with a sheet, the seeded library character Ewan Hale under another case (offered as that character), and
 * someone the chapters say nothing about.
 */
export const CAST_PEOPLE = [
  { name: 'Tess Marrow', personality: 'Blunt, and fond of a wager.', looks: 'Red-haired, with a ferryman\'s shoulders.', voice: '', story: 'She wants the bell rope for her ferry.', reason: 'She argues with Mara on the quay.', chapter: 1 },
  { name: 'ewan  HALE', personality: 'Not his sheet.', looks: '', voice: '', story: 'He carries messages up the tower stair.', reason: 'He brings the letter.', chapter: 2 },
  { name: 'Old Brine', personality: '', looks: '', voice: '', story: '', reason: 'He shouts once from the harbour wall.', chapter: 2 },
];

/** A valid 1×1 PNG the mock images endpoint answers with, so the browser can render a candidate. */
export const PORTRAIT_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** The mock's plan directions: three different directions with concrete chapters. */
export const PLAN_DIRECTIONS = {
  directions: [
    {
      title: 'The device in the cellar',
      pitch: 'The lamp is not a lamp. Mara is shown what her father kept under the floor and what it wants.',
      chapters: [
        { title: 'Under the floor', beats: ['Mara hears a hum below the chart room', 'her father\'s key still fits the hatch'] },
        { title: 'It asks', beats: ['the device answers in her father\'s voice', 'she lies to it about the light'] },
      ],
    },
    {
      title: 'A false kindness',
      pitch: 'A stranger comes ashore with warm bread and better answers, and the village begins to prefer him.',
      chapters: [
        { title: 'The stranger', beats: ['a boat arrives before the storm', 'he knows the lamp\'s history better than Mara'] },
        { title: 'Bread and salt', beats: ['the village invites him to stay', 'Mara finds his charts of the causeway'] },
      ],
    },
    {
      title: 'The last keeper',
      pitch: 'The light must be put out for good, and only Mara can decide what the coast becomes without it.',
      chapters: [
        { title: 'The order', beats: ['a letter says the light will be automated', 'Mara refuses to sign'] },
        { title: 'Dark water', beats: ['she climbs the tower one last time', 'the lamp goes out and the gulls go quiet'] },
      ],
    },
  ],
};

/** The CRC-32 table PNG chunks need. */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/**
 * One PNG chunk: length, type, data, CRC.
 * @param type the four-letter chunk type
 * @param data the chunk's data
 */
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) crc = CRC_TABLE[(crc ^ out[i]!) & 0xff]! ^ (crc >>> 8);
  view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return out;
}

/**
 * A synthetic grayscale PNG of black and white vertical stripes: the harshest picture to put text over.
 * @param width width in pixels
 * @param height height in pixels
 * @param band the stripe width in pixels
 * @returns the PNG file's bytes
 */
export function stripedPng(width = 1200, height = 400, band = 6): Uint8Array {
  const raw = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw[y * (width + 1) + 1 + x] = Math.floor(x / band) % 2 ? 255 : 0;
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head[8] = 8; // bit depth; colour type 0 (grayscale) follows as zero
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', head), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', new Uint8Array())];
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    png.set(p, at);
    at += p.length;
  }
  return png;
}

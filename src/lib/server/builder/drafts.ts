import type { Database } from 'bun:sqlite';
import { characters, type CharacterRow } from '../characters/repo';
import * as characterService from '../characters/service';
import { UserError } from '../errors';
import type { ChatParams } from '../llm/client';
import { resolveGlobalModel } from '../models/settings';
import { abortGeneration, latestGenerationFor, startGeneration, type EndStatus, type GenerationRow } from '../workbench/generations';
import { expandMessages, sheetMessages } from './prompts';
import { parseSheet, type Sheet } from './reply';

type Env = Record<string, string | undefined>;

/** The state of a draft as the pages show it. */
export type DraftStatus = 'running' | 'ready' | 'unreadable' | 'failed' | 'stopped' | 'empty';

/** One draft as the pages show it: its identity, where its run is, and the proposal once the run reads. */
export type DraftView = {
  id: number;
  characterId: number | null;
  description: string;
  status: DraftStatus;
  generationId: number | null;
  proposal: Sheet | null;
  reply: string;
  reasoning: string;
  error: string | null;
};

/** One field an expansion proposes to change, with the current text and whether the field is empty. */
export type FieldProposal = {
  field: 'tags' | 'personality' | 'looks' | 'voice';
  current: string;
  proposed: string;
  fills: boolean;
};

/** One stored draft row. */
type DraftRow = {
  id: number;
  owner_id: number;
  character_id: number | null;
  description: string;
  reply: string;
  reasoning: string;
  model: string | null;
  usage_json: string | null;
  outcome: 'ok' | 'unreadable' | null;
  proposal_json: string | null;
  created_at: string;
};

const DRAFT_COLS = 'id, owner_id, character_id, description, reply, reasoning, model, usage_json, outcome, proposal_json, created_at';

/** The longest description or note accepted. */
const MAX_TEXT = 2000;

/** Reads a character's stored tags JSON, tolerating old or bad data. */
function tagsOf(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

/** The description of a new-character draft, trimmed, refusing it blank or over the limit. */
function checkedDescription(value: string): string {
  const text = value.trim();
  if (!text) throw new UserError('Describe the character first.', 400);
  if (text.length > MAX_TEXT) throw new UserError(`A description can be ${MAX_TEXT} characters at most.`, 400);
  return text;
}

/** The note of an expansion, trimmed, refusing it over the limit (a blank note is allowed: fill what is empty). */
function checkedNote(value: string): string {
  const text = value.trim();
  if (text.length > MAX_TEXT) throw new UserError(`A note can be ${MAX_TEXT} characters at most.`, 400);
  return text;
}

/** The draft row owned by the user, refusing a 404 when it does not exist or is someone else's. */
function ownedDraft(db: Database, ownerId: number, draftId: number): DraftRow {
  const row = db.query(`SELECT ${DRAFT_COLS} FROM character_drafts WHERE id = ? AND owner_id = ?`).get(draftId, ownerId) as DraftRow | null;
  if (!row) throw new UserError('Draft not found', 404);
  return row;
}

/** The parsed proposal stored on a draft, or null when it has none. */
function proposalOf(row: Pick<DraftRow, 'proposal_json'>): Sheet | null {
  if (!row.proposal_json) return null;
  try {
    const v = JSON.parse(row.proposal_json) as Sheet;
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

/** The newest sheet generation that wrote into a draft, or null. */
function latestSheetGeneration(db: Database, draftId: number): GenerationRow | null {
  return latestGenerationFor(db, 'sheet', draftId);
}

/** The status derived from the draft and its newest generation. */
function statusOf(db: Database, row: DraftRow): DraftStatus {
  const gen = latestSheetGeneration(db, row.id);
  if (gen && (gen.status === 'pending' || gen.status === 'streaming')) return 'running';
  if (gen?.status === 'error') return 'failed';
  if (gen?.status === 'aborted') return 'stopped';
  if (row.outcome === 'ok') return 'ready';
  if (row.outcome === 'unreadable') return 'unreadable';
  return 'empty';
}

/** A draft row as the pages show it. */
function viewOf(db: Database, row: DraftRow): DraftView {
  const gen = latestSheetGeneration(db, row.id);
  return {
    id: row.id,
    characterId: row.character_id,
    description: row.description,
    status: statusOf(db, row),
    generationId: gen?.id ?? null,
    proposal: proposalOf(row),
    reply: row.reply,
    reasoning: row.reasoning,
    error: gen?.error ?? null,
  };
}

/** Tags as a set of trimmed, lower-cased keys, blanks dropped. */
function tagSet(tags: string[]): Set<string> {
  const set = new Set<string>();
  for (const tag of tags) {
    const key = tag.trim().toLowerCase();
    if (key) set.add(key);
  }
  return set;
}

/** Whether two tag lists are the same set ignoring case, order and blanks. */
function sameTags(a: string[], b: string[]): boolean {
  const left = tagSet(a);
  const right = tagSet(b);
  if (left.size !== right.size) return false;
  for (const tag of left) if (!right.has(tag)) return false;
  return true;
}

/**
 * The proposals that are still worth showing: each field whose proposal differs from the character's text now, never
 * the name. Tags compare as normalised sets ignoring case; text compares trimmed; an empty proposal is not a proposal.
 * The text shown is the current value and the proposed one, tags joined with ", ", and fills is true when the current
 * text is empty.
 */
function fieldsFor(character: CharacterRow, proposal: Sheet): FieldProposal[] {
  const fields: FieldProposal[] = [];
  const currentTags = tagsOf(character.tags);
  if (proposal.tags.length > 0 && !sameTags(currentTags, proposal.tags)) {
    fields.push({ field: 'tags', current: currentTags.join(', '), proposed: proposal.tags.join(', '), fills: currentTags.length === 0 });
  }
  for (const field of ['personality', 'looks', 'voice'] as const) {
    const current = character[field];
    const proposed = proposal[field].trim();
    if (proposed !== '' && proposed !== current.trim()) {
      fields.push({ field, current, proposed, fills: current.trim() === '' });
    }
  }
  return fields;
}

/**
 * Deletes a draft and the sheet generations that wrote into it: aborts a live run first, then deletes the generation
 * rows and the draft, so nothing dangles.
 */
function deleteDraftRows(db: Database, draftId: number): void {
  const live = db.query("SELECT id FROM generations WHERE kind = 'sheet' AND target_id = ? AND status IN ('pending','streaming')").all(draftId) as { id: number }[];
  for (const g of live) abortGeneration(db, g.id);
  db.query("DELETE FROM generations WHERE kind = 'sheet' AND target_id = ?").run(draftId);
  db.query('DELETE FROM character_drafts WHERE id = ?').run(draftId);
}

/**
 * Starts a sheet run for a new character. Without a draft id it inserts a new draft; with one it is "Draft again" on
 * that new-character draft: its description is updated and its reply, reasoning, outcome, proposal, model and usage are
 * cleared first. The update and the start share one transaction, so a busy refusal leaves the draft untouched.
 * @param db open database
 * @param env environment variables, for the writer connection's key
 * @param ownerId owning user
 * @param description the author's description
 * @param draftId the new-character draft to try again, if any
 * @returns the draft id and the generation id
 * @throws UserError 400 (blank or over-long description, 404 when the draft is not the owner's new-character draft)
 * @throws NotConfiguredError when the writer has no global connection or model
 * @throws DraftBusyError when the draft already has a live sheet run
 */
export function startSheet(db: Database, env: Env, ownerId: number, description: string, draftId?: number): { draftId: number; generationId: number } {
  const text = checkedDescription(description);
  const { settings, conn } = resolveGlobalModel('writer', db, env);
  const params: ChatParams = { model: settings.model!, messages: sheetMessages(text), temperature: settings.temperature, maxTokens: settings.max_tokens, reasoningEffort: settings.reasoning_effort };
  return db.transaction(() => {
    let id: number;
    if (draftId !== undefined) {
      const row = ownedDraft(db, ownerId, draftId);
      if (row.character_id !== null) throw new UserError('Draft not found', 404);
      db.query("UPDATE character_drafts SET description = ?, reply = '', reasoning = '', outcome = NULL, proposal_json = NULL, model = NULL, usage_json = NULL WHERE id = ?").run(text, draftId);
      id = draftId;
    } else {
      id = Number(db.query('INSERT INTO character_drafts (owner_id, description) VALUES (?, ?)').run(ownerId, text).lastInsertRowid);
    }
    const generationId = startGeneration(db, {
      scope: { ownerId },
      target: { kind: 'sheet', draftId: id },
      conn,
      params,
      onEnd: (status) => finishDraft(db, id, status),
    });
    return { draftId: id, generationId };
  })();
}

/**
 * Starts an expansion run on a character: replaces any open expansion draft for her (aborting its live run and deleting
 * its sheet generations) with a new draft carrying the note. The request carries her current sheet.
 * @param db open database
 * @param env environment variables, for the writer connection's key
 * @param ownerId owning user
 * @param characterId the character to expand
 * @param note what to change or add; blank asks for what is empty
 * @returns the new draft id and the generation id
 * @throws UserError 404 (the character is not the owner's), 400 (the note is over the limit)
 * @throws NotConfiguredError when the writer has no global connection or model
 */
export function startExpansion(db: Database, env: Env, ownerId: number, characterId: number, note: string): { draftId: number; generationId: number } {
  const character = characters.owned(db, ownerId, characterId);
  if (!character) throw new UserError('Character not found', 404);
  const text = checkedNote(note);
  const { settings, conn } = resolveGlobalModel('writer', db, env);
  const current: Sheet = {
    name: character.name,
    tags: tagsOf(character.tags),
    personality: character.personality,
    looks: character.looks,
    voice: character.voice,
  };
  const params: ChatParams = { model: settings.model!, messages: expandMessages(current, text), temperature: settings.temperature, maxTokens: settings.max_tokens, reasoningEffort: settings.reasoning_effort };
  return db.transaction(() => {
    const existing = db.query('SELECT id FROM character_drafts WHERE owner_id = ? AND character_id = ?').all(ownerId, characterId) as { id: number }[];
    for (const old of existing) deleteDraftRows(db, old.id);
    const id = Number(db.query('INSERT INTO character_drafts (owner_id, character_id, description) VALUES (?, ?, ?)').run(ownerId, characterId, text).lastInsertRowid);
    const generationId = startGeneration(db, {
      scope: { ownerId },
      target: { kind: 'sheet', draftId: id },
      conn,
      params,
      onEnd: (status) => finishDraft(db, id, status),
    });
    return { draftId: id, generationId };
  })();
}

/**
 * One draft as the pages show it, or null when it does not exist or is someone else's.
 * @param db open database
 * @param ownerId owning user
 * @param draftId draft id
 */
export function draft(db: Database, ownerId: number, draftId: number): DraftView | null {
  const row = db.query(`SELECT ${DRAFT_COLS} FROM character_drafts WHERE id = ? AND owner_id = ?`).get(draftId, ownerId) as DraftRow | null;
  return row ? viewOf(db, row) : null;
}

/**
 * The owner's new-character drafts, newest first, each with its derived status. Expansion drafts are not listed here;
 * they show on their character's sheet.
 * @param db open database
 * @param ownerId owning user
 */
export function openDrafts(db: Database, ownerId: number): { id: number; description: string; status: DraftStatus }[] {
  const rows = db.query(`SELECT ${DRAFT_COLS} FROM character_drafts WHERE owner_id = ? AND character_id IS NULL ORDER BY id DESC`).all(ownerId) as DraftRow[];
  return rows.map((row) => ({ id: row.id, description: row.description, status: statusOf(db, row) }));
}

/**
 * Creates a character from a draft's sheet as the author edited it, then deletes the draft (and its sheet generations)
 * in the same transaction. The draft is kept when the name is blank or already taken, so the author can fix it.
 * @param db open database
 * @param ownerId owning user
 * @param draftId the new-character draft
 * @param sheet the sheet as the author edited it
 * @returns the new character id
 * @throws UserError 404 (not the owner's new-character draft), 400 (blank name), 409 (another character has the name)
 */
export function createFromDraft(db: Database, ownerId: number, draftId: number, sheet: Sheet): number {
  return db.transaction(() => {
    const row = ownedDraft(db, ownerId, draftId);
    if (row.character_id !== null) throw new UserError('Draft not found', 404);
    const name = sheet.name.trim();
    if (!name) throw new UserError('A character needs a name.', 400);
    characterService.refuseTakenName(db, ownerId, name);
    const id = characterService.create(db, ownerId, name);
    characterService.saveField(db, ownerId, id, 'personality', sheet.personality);
    characterService.saveField(db, ownerId, id, 'looks', sheet.looks);
    characterService.saveField(db, ownerId, id, 'voice', sheet.voice);
    characterService.setTags(db, ownerId, id, sheet.tags);
    deleteDraftRows(db, draftId);
    return id;
  })();
}

/**
 * The newest expansion draft of a character with the fields that still differ from her text now. Null when the
 * character is not the owner's or she has no expansion draft. A draft that is not ready (running, failed, stopped,
 * unreadable) comes back with no fields; a ready one with nothing different also comes back with no fields.
 * @param db open database
 * @param ownerId owning user
 * @param characterId character id
 */
export function expansion(db: Database, ownerId: number, characterId: number): { draft: DraftView; fields: FieldProposal[] } | null {
  const character = characters.owned(db, ownerId, characterId);
  if (!character) return null;
  const row = db.query(`SELECT ${DRAFT_COLS} FROM character_drafts WHERE owner_id = ? AND character_id = ? ORDER BY id DESC LIMIT 1`).get(ownerId, characterId) as DraftRow | null;
  if (!row) return null;
  const view = viewOf(db, row);
  const proposal = view.proposal;
  if (view.status !== 'ready' || !proposal) return { draft: view, fields: [] };
  return { draft: view, fields: fieldsFor(character, proposal) };
}

/**
 * Writes the chosen proposals to the character, then deletes the draft (and its sheet generations) in one transaction.
 * Only fields that are still proposals are written: a field not among them, or a field whose proposal now equals the
 * character's text, is ignored. The name is never touched.
 * @param db open database
 * @param ownerId owning user
 * @param draftId the expansion draft
 * @param use the fields to write
 * @throws UserError 404 (not the owner's expansion draft)
 */
export function applyExpansion(db: Database, ownerId: number, draftId: number, use: FieldProposal['field'][]): void {
  db.transaction(() => {
    const row = ownedDraft(db, ownerId, draftId);
    if (row.character_id === null) throw new UserError('Draft not found', 404);
    const character = characters.owned(db, ownerId, row.character_id);
    if (!character) throw new UserError('Character not found', 404);
    const proposal = proposalOf(row);
    if (proposal) {
      const chosen = new Set(use);
      for (const field of fieldsFor(character, proposal)) {
        if (!chosen.has(field.field)) continue;
        if (field.field === 'tags') characterService.setTags(db, ownerId, character.id, proposal.tags);
        else characterService.saveField(db, ownerId, character.id, field.field, proposal[field.field]);
      }
    }
    deleteDraftRows(db, draftId);
  })();
}

/**
 * Discards a draft: aborts its live run, deletes its sheet generations and the draft, leaving the character untouched.
 * @param db open database
 * @param ownerId owning user
 * @param draftId draft id
 * @throws UserError 404 when the draft is not the owner's
 */
export function discardDraft(db: Database, ownerId: number, draftId: number): void {
  db.transaction(() => {
    ownedDraft(db, ownerId, draftId);
    deleteDraftRows(db, draftId);
  })();
}

/**
 * Stops a draft's live run, keeping the draft and its description for Draft again. A no-op when nothing is running.
 * @param db open database
 * @param ownerId owning user
 * @param draftId draft id
 * @throws UserError 404 when the draft is not the owner's
 */
export function stopDraft(db: Database, ownerId: number, draftId: number): void {
  ownedDraft(db, ownerId, draftId);
  const live = db.query("SELECT id FROM generations WHERE kind = 'sheet' AND target_id = ? AND status IN ('pending','streaming')").all(draftId) as { id: number }[];
  for (const g of live) abortGeneration(db, g.id);
}

/**
 * Stores the outcome of a sheet run that ended (the generation's onEnd). Only a 'done' run is read: a readable reply
 * records 'ok' with its parsed proposal, an unreadable one records 'unreadable' with no proposal. An error or abort
 * changes nothing, so the draft keeps its description and its raw reply.
 * @param db open database
 * @param draftId character draft id
 * @param status how the generation ended
 */
export function finishDraft(db: Database, draftId: number, status: EndStatus): void {
  if (status !== 'done') return;
  const row = db.query(`SELECT ${DRAFT_COLS} FROM character_drafts WHERE id = ?`).get(draftId) as DraftRow | null;
  if (!row) return;
  const parsed = parseSheet(row.reply);
  if (!parsed.readable) {
    db.query("UPDATE character_drafts SET outcome = 'unreadable', proposal_json = NULL WHERE id = ?").run(draftId);
    return;
  }
  db.query("UPDATE character_drafts SET outcome = 'ok', proposal_json = ? WHERE id = ?").run(JSON.stringify(parsed.sheet), draftId);
}

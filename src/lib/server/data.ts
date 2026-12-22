import type { Database } from 'bun:sqlite';
import type { ConnectionRow } from './connections/repo';
import { connections as connectionsRepo } from './connections/repo';
import type { Candidate } from './import/text';
import type { ChatMessage, ModelInfo, Usage } from './llm/client';
import type { CharacterRow } from './characters/repo';
import * as characterService from './characters/service';
import * as galleryService from './characters/gallery';
import * as summaryActions from './summaries/actions';
import type { ChapterSummary, SummaryStanding } from './summaries/actions';
import * as storymapActions from './storymap/actions';
import type { CirclePerson, MapChapter, MapCircle, MapStanding, MapView } from './storymap/actions';
import type { CharacterCard, CharacterDetail, StarterCard } from './characters/service';
import type { GalleryItem } from './characters/gallery';
import { offeredStarter, offeredStarters } from './starters/index';
import * as castService from './cast/service';
import { everything } from './export/everything';
import type { CastView } from './cast/service';
import type { CastMember } from './cast/repo';
import { stories as storiesRepo, type StoryCardRow, type StoryRow } from './stories/repo';
import { storyPicture } from './stories/picture';
import { editorSettings, writerSettings, type ModelSettingsRow } from './models/settings';
import { chapters as chaptersRepo, type ChapterRow, type RevisionRow } from './storyline/repo';
import * as review from './review/actions';
import * as notes from './notes/actions';
import type { NotesState } from './notes/actions';
import * as castSuggest from './castsuggest/actions';
import type { CastSuggestState } from './castsuggest/actions';
import type { ReviewState } from './review/actions';
import * as builder from './builder/drafts';
import type { Sheet } from './builder/reply';
import type { DraftStatus, DraftView, FieldProposal } from './builder/drafts';
import { DEFAULT_PICTURE_STYLE, DEFAULT_SCENE_STYLE, pictureSettings, type PictureSettings, type PictureSettingsPatch, type PictureSize } from './pictures/settings';
import * as picturesEngine from './pictures/runs';
import type { PictureDraftView, PicturesState } from './pictures/runs';
import * as storyPicturesEngine from './pictures/story';
import type { StoryPictureDraft, StoryPictureState } from './pictures/story';
import { trialOf, trialStatus, type TrialStatus } from './policy/trial';
import { progress as guideProgress, type GuideProgress, type GuideStepKey } from './guide/progress';
import * as planActions from './plan/actions';
import type { IdeasState, PlanState } from './plan/actions';
import type { PlanChapterRow } from './plan/outline';
import type { AskRunView, AskState, DirectionView } from './plan/runs';
import * as actions from './workbench/actions';
import { getGeneration, liveRuns, type GenerationRow, type LiveRun } from './workbench/generations';
import { threads as threadsRepo } from './workbench/threads';
import { drafts as draftsRepo } from './workbench/drafts';
import * as services from './services';
import type { ConnectionStatusView, FormFields, MaskedConnection, TestVerdict } from './services';

export type { WorkbenchState, GenInfo } from './workbench/actions';
export type { FindingView, ReviewState } from './review/actions';
export type { NotesState, SuggestionView } from './notes/actions';
export type { CastSuggestState, CastSuggestionView, CastPersonView, CastHistoryEntry } from './castsuggest/actions';
export type { CastField } from './castsuggest/apply';
export type { ConnectionStatusView, FormFields, MaskedConnection, StoryField, TestVerdict } from './services';
export type { CharacterCard, CharacterDetail, StarterCard } from './characters/service';
export type { GalleryItem } from './characters/gallery';
export type { ChapterSummary, SummaryStanding };
export type { CirclePerson, MapChapter, MapCircle, MapStanding, MapView };
export type { CastMember, CastView };
export type { Sheet, DraftStatus, DraftView, FieldProposal };
export type { PictureSettings, PictureSize, PictureSettingsPatch };
export type { PictureDraftView, PicturesState };
export type { StoryPictureDraft, StoryPictureState };
export type { PlanState, IdeasState, PlanChapterRow, AskRunView, AskState, DirectionView };
export type { GuideProgress, GuideStepKey };
export type { Failure, FailureKind } from './connections/status';
export type { ModelSettingsRow };
export type { GenerationKind, LiveRun } from './workbench/generations';
export type { ConnectionRow, StoryRow, CharacterRow, StoryCardRow, ChapterRow, RevisionRow, GenerationRow, Candidate, ModelInfo };
export { UserError, toUserError } from './errors';
export { STORY_FIELDS } from './services';
export { DEFAULT_GENERATE_TEMPLATE } from './stories/repo';
export { DEFAULT_BRAINSTORM_TEMPLATE } from './db';
export { latestAcceptedId } from './workbench/actions';

type Env = Record<string, string | undefined>;
type WorkbenchState = import('./workbench/actions').WorkbenchState;

/**
 * The async data facade: every method returns a Promise and wraps one synchronous engine call (or one synchronous
 * transaction) without the db/env parameters. It is the seam a future MySQL backend replaces.
 */
export interface Data {
  connections: {
    /** Saved connections with keys masked. */
    list(): Promise<MaskedConnection[]>;
    get(id: number): Promise<ConnectionRow | null>;
    save(form: FormFields): Promise<number>;
    remove(id: number): Promise<void>;
    test(id: number): Promise<TestVerdict>;
    /** Saves the form and tests the saved connection in one step. */
    saveAndTest(form: FormFields): Promise<{ id: number; verdict: TestVerdict }>;
    /** The last test outcome of a connection (null when it does not exist). */
    status(id: number): Promise<ConnectionStatusView | null>;
    testModel(id: number, model: string): Promise<{ ms: number; promptTokens: number | null; completionTokens: number | null; content: string }>;
    models(connectionId: number | null): Promise<{ models: ModelInfo[]; warning?: string }>;
  };
  stories: {
    list(ownerId: number): Promise<StoryRow[]>;
    /** The Stories page's cards: counts, draft flag and newest work, newest first. */
    cards(ownerId: number): Promise<StoryCardRow[]>;
    /** One story's card as cards gives it, or null when it is not the user's. */
    card(ownerId: number, id: number): Promise<StoryCardRow | null>;
    get(ownerId: number, id: number): Promise<StoryRow | null>;
    create(ownerId: number, form: FormFields): Promise<number>;
    saveField(ownerId: number, storyId: number, field: string, value: string): Promise<void>;
    appendToPad(ownerId: number, storyId: number, text: string, chapter: string): Promise<string>;
    /** Deletes the story and everything in it for good (the characters stay); refused while the model works on it. */
    remove(ownerId: number, storyId: number): Promise<void>;
    /** The kept story picture's type and bytes, or null (none kept, or not the user's story). */
    picture(ownerId: number, storyId: number): Promise<{ mime: string; bytes: Uint8Array } | null>;
    /** The kept story picture's version and position (no bytes), or null when none is kept. */
    pictureInfo(ownerId: number, storyId: number): Promise<{ version: number; position: number } | null>;
    /** Keeps (or replaces) the story's picture; the type comes from the bytes. Returns the new version. */
    setPicture(ownerId: number, storyId: number, input: { mime: string; bytes: Uint8Array; position?: number }): Promise<number>;
    /** Moves the kept picture behind the card, 0 (top) to 100 (bottom). */
    setPicturePosition(ownerId: number, storyId: number, position: number): Promise<void>;
    /** Drops the kept picture. */
    removePicture(ownerId: number, storyId: number): Promise<void>;
  };
  characters: {
    /** The user's characters as cards (tags, picture version, stories), by name. */
    list(ownerId: number): Promise<CharacterCard[]>;
    /** One character's sheet, or null when it is not the user's. */
    get(ownerId: number, id: number): Promise<CharacterDetail | null>;
    /** Creates a library character; a blank name is refused. */
    create(ownerId: number, name: string): Promise<number>;
    /** Saves one autosaving sheet field (name, personality, looks or voice). */
    saveField(ownerId: number, id: number, field: 'name' | 'personality' | 'looks' | 'voice', value: string): Promise<void>;
    /** Normalises and saves tags; returns the saved list. */
    setTags(ownerId: number, id: number, tags: string[]): Promise<string[]>;
    /** Every tag the user's characters use, distinct and sorted. */
    allTags(ownerId: number): Promise<string[]>;
    /** Stores a picture (type by signature) or removes it (null); returns the new version. A gallery id becomes the marked gallery picture. */
    setPicture(ownerId: number, id: number, file: { mime: string; bytes: Uint8Array } | null, galleryId?: number): Promise<number>;
    picture(ownerId: number, id: number): Promise<{ mime: string; bytes: Uint8Array } | null>;
    /** The character's gallery pictures, oldest first (no bytes). */
    gallery(ownerId: number, id: number): Promise<GalleryItem[]>;
    /** Adds a view-size picture and an optional thumb to the gallery; returns the new gallery picture id. */
    addGalleryPicture(ownerId: number, id: number, picture: Uint8Array, thumb: Uint8Array | null): Promise<number>;
    /** Deletes one gallery picture; the portrait stays as it is. */
    removeGalleryPicture(ownerId: number, id: number, pictureId: number): Promise<void>;
    /** A gallery picture's bytes (the thumb falls back to the picture when none was stored), or null. */
    galleryPicture(ownerId: number, id: number, pictureId: number, which: 'picture' | 'thumb'): Promise<{ mime: string; bytes: Uint8Array } | null>;
    /** Deletes a character; casts and points of view follow. */
    remove(ownerId: number, id: number): Promise<void>;
    /** Imports a SillyTavern card into the library, optionally adding it to a story's cast. */
    importCard(ownerId: number, card: Uint8Array, picture: { mime: string; bytes: Uint8Array } | null, storyId?: number): Promise<{ id: number; droppedSystemPrompt: boolean }>;
    /** The starters offered here, each marked when the user already has a character of that name. */
    starters(ownerId: number): Promise<StarterCard[]>;
    /** Copies an offered starter (with its portrait, when given) into the library; null when the slug is not offered. */
    addStarter(ownerId: number, slug: string, portrait: { mime: string; bytes: Uint8Array } | null): Promise<number | null>;
    /** Whether a starter is offered here (OPENQUIRE_STARTERS), so its portrait may be served. */
    starterOffered(slug: string): Promise<boolean>;
  };
  builder: {
    /** Starts a sheet run for a new character, or drafts again on a new-character draft; the draft and generation ids. */
    startSheet(ownerId: number, description: string, draftId?: number): Promise<{ draftId: number; generationId: number }>;
    /** Starts an expansion run, replacing any open expansion draft for the character; the new draft and generation ids. */
    startExpansion(ownerId: number, characterId: number, note: string): Promise<{ draftId: number; generationId: number }>;
    /** One draft with its derived status and proposal, or null when it is not the owner's. */
    draft(ownerId: number, draftId: number): Promise<DraftView | null>;
    /** The owner's new-character drafts, newest first. */
    openDrafts(ownerId: number): Promise<{ id: number; description: string; status: DraftStatus }[]>;
    /** Creates the character from the sheet as edited, then deletes the draft; returns the new character id. */
    createFromDraft(ownerId: number, draftId: number, sheet: Sheet): Promise<number>;
    /** The newest expansion draft of a character and the fields still worth showing; null when there is no draft. */
    expansion(ownerId: number, characterId: number): Promise<{ draft: DraftView; fields: FieldProposal[] } | null>;
    /** Writes the chosen proposals to the character and deletes the draft. */
    applyExpansion(ownerId: number, draftId: number, use: FieldProposal['field'][]): Promise<void>;
    /** Discards a draft, aborting a live run first. */
    discardDraft(ownerId: number, draftId: number): Promise<void>;
    /** Stops a draft's live run, keeping the draft. */
    stopDraft(ownerId: number, draftId: number): Promise<void>;
  };
  pictures: {
    /** The global picture settings (created with the default style on first read). */
    settings(): Promise<PictureSettings>;
    /** The style a fresh install starts with; the Reset button fills the form with it. */
    defaultStyle(): Promise<string>;
    /** The style for story pictures a fresh install starts with; its Reset button fills the form with it. */
    defaultSceneStyle(): Promise<string>;
    /** Saves the posted connection, model, size, style and scene style (`sceneStyle`); a refusal names its field. */
    saveSettings(form: FormData): Promise<void>;
    /** One character's picture state: whether pictures are set up, and its one draft. */
    state(ownerId: number, characterId: number): Promise<PicturesState>;
    /** Replaces the candidate and starts making a new picture; the draft and generation ids. */
    generate(ownerId: number, characterId: number, prompt?: string): Promise<{ draftId: number; generationId: number }>;
    /** The candidate's bytes for the maker's preview, or null. */
    candidate(ownerId: number, characterId: number): Promise<{ mime: string; bytes: Uint8Array } | null>;
    /** Discards the candidate, aborting a live run first. */
    discard(ownerId: number, draftId: number): Promise<void>;
    /** Stops a live picture run, keeping the candidate and its prompt. */
    stop(ownerId: number, draftId: number): Promise<void>;
  };
  storyPictures: {
    /** A story's picture state: set up, on the trial, anything to read, the kept picture (no bytes) and the candidate; 404 for another owner's story. */
    state(ownerId: number, storyId: number): Promise<StoryPictureState>;
    /** Replaces the candidate and starts a new one: a scene from the writer, then its picture; the candidate and scene run ids. */
    start(ownerId: number, storyId: number): Promise<{ draftId: number; generationId: number }>;
    /** Stops the candidate's live run (scene or picture), keeping the candidate. */
    stop(ownerId: number, draftId: number): Promise<void>;
    /** Discards the candidate, stopping a live run first; the kept picture stays. */
    discard(ownerId: number, draftId: number): Promise<void>;
    /** The candidate's picture bytes, or null when it has none yet. */
    candidate(ownerId: number, storyId: number): Promise<{ mime: string; bytes: Uint8Array } | null>;
  };
  guide: {
    /** How far the owner has got along the seven getting-started steps, from what exists. */
    progress(ownerId: number): Promise<GuideProgress>;
  };
  trial: {
    /** What the pages say about the free trial; null in local mode and when no trial is configured. */
    status(): Promise<TrialStatus | null>;
  };
  plan: {
    /** The plan page's state, or null when the story is not the owner's. */
    state(ownerId: number, storyId: number): Promise<PlanState | null>;
    /** Appends an empty planned card. */
    addChapter(ownerId: number, storyId: number): Promise<PlanChapterRow>;
    /** Saves a card's title or beats as typed. */
    saveChapter(ownerId: number, id: number, field: string, value: string): Promise<void>;
    /** Moves a card one place up or down among the planned cards. */
    moveChapter(ownerId: number, id: number, dir: string): Promise<void>;
    /** Deletes a planned card. */
    removeChapter(ownerId: number, id: number): Promise<void>;
    /** Saves the lean, asks the writer for directions and starts the run. */
    ask(ownerId: number, storyId: number, input: { kind: 'next' | 'ending'; count: number; lean: string }): Promise<{ runId: number; generationId: number }>;
    /** Adds every chapter of a direction to the outline and deletes the direction. */
    takeDirection(ownerId: number, id: number): Promise<{ added: number }>;
    /** Adds one beat of a direction to a planned card (or 'new') and marks it used. */
    addBeat(ownerId: number, id: number, c: number, b: number, target: number | 'new'): Promise<{ cardId: number; number: number }>;
    /** Adds one chapter of a direction as a new planned card and marks it used. */
    addDirectionChapter(ownerId: number, id: number, c: number): Promise<{ cardId: number; number: number }>;
    /** Undoes the add of one beat: its line goes from the card it went to, and the used mark is cleared. */
    removeBeat(ownerId: number, id: number, c: number, b: number): Promise<{ removed: boolean; number: number | null }>;
    /** Undoes the add of a whole chapter: the card it made goes when it is unchanged, and the used mark is cleared. */
    removeDirectionChapter(ownerId: number, id: number, c: number): Promise<{ removed: boolean }>;
    /** Dismisses one direction. */
    dismissDirection(ownerId: number, id: number): Promise<void>;
    /** Dismisses every direction of one ask. */
    dismissRun(ownerId: number, storyId: number, runId: number): Promise<void>;
    /** Stops the story's live ask, if any. */
    stopAsk(ownerId: number, storyId: number): Promise<void>;
    /** Keeps the newest ask's prose reply (the writer wrote a chapter instead of directions) as the next draft. */
    useReplyAsDraft(ownerId: number, storyId: number): Promise<{ draftId: number }>;
    /** Adds a planned card's title and beats to the story's active guide and marks it as writing the card. */
    useInGuide(ownerId: number, storyId: number, planChapterId: number, currentGuide?: string): Promise<{ guide: string }>;
    /** The ideas panel's state (the ask bar and the next-chapter asks), or null when the story is not the owner's. */
    ideas(ownerId: number, storyId: number): Promise<IdeasState | null>;
    /** Adds one beat of a direction to the active guide as a new last line and marks it with the thread. */
    guideAddBeat(ownerId: number, storyId: number, id: number, c: number, b: number, currentGuide?: string): Promise<{ guide: string }>;
    /** Adds the unused beats of one direction chapter to the active guide, each marked with the thread. */
    guideAddChapter(ownerId: number, storyId: number, id: number, c: number, currentGuide?: string): Promise<{ guide: string; added: number }>;
    /** Takes a beat back out of the active guide and clears its mark; only the thread that took it may. */
    guideRemoveBeat(ownerId: number, storyId: number, id: number, c: number, b: number, currentGuide?: string): Promise<{ guide: string; removed: boolean }>;
  };
  cast: {
    /** The story's cast in cast order and its point of view (null: the narrator); a 404 refusal when the story is not the owner's. */
    list(ownerId: number, storyId: number): Promise<CastView>;
    /** Adds one of the owner's characters at the end of the cast (again: nothing). */
    add(ownerId: number, storyId: number, characterId: number): Promise<void>;
    /** Takes a member out of the cast with her layer; a point of view on her falls back to the narrator. */
    remove(ownerId: number, storyId: number, characterId: number): Promise<void>;
    /** Saves a member's "In this story" text. */
    setLayer(ownerId: number, storyId: number, characterId: number, layer: string): Promise<void>;
    /** Sets the point of view to a member, or the narrator (null). */
    setPov(ownerId: number, storyId: number, characterId: number | null): Promise<void>;
  };
  editor: {
    /** The global editor settings (created with the default prompt on first read). */
    global(): Promise<ModelSettingsRow>;
    /** The story's own editor settings (or null) and the ones that apply; null when the story is not the owner's. */
    forStory(ownerId: number, storyId: number): Promise<{ override: ModelSettingsRow | null; effective: ModelSettingsRow } | null>;
    setOverride(ownerId: number, storyId: number, on: boolean): Promise<void>;
    /** Saves the global settings (storyId null) or the story's own. */
    save(ownerId: number, storyId: number | null, form: FormFields): Promise<{ settings: ModelSettingsRow; models: ModelInfo[]; warning?: string }>;
  };
  writer: {
    /** The global writer settings (created with the default writer prompt on first read). */
    global(): Promise<ModelSettingsRow>;
    /** The story's own writer settings (or null) and the ones that apply; null when the story is not the owner's. */
    forStory(ownerId: number, storyId: number): Promise<{ override: ModelSettingsRow | null; effective: ModelSettingsRow } | null>;
    setOverride(ownerId: number, storyId: number, on: boolean): Promise<void>;
    /** Saves the global settings (storyId null) or the story's own. */
    save(ownerId: number, storyId: number | null, form: FormFields): Promise<{ settings: ModelSettingsRow; models: ModelInfo[]; warning?: string }>;
  };
  chapters: {
    get(id: number): Promise<ChapterRow | null>;
    list(storyId: number): Promise<ChapterRow[]>;
    trashed(storyId: number): Promise<ChapterRow[]>;
    save(ownerId: number, chapterId: number, body: unknown): Promise<void>;
    move(id: number, direction: 'up' | 'down'): Promise<void>;
    moveTo(id: number, position: number): Promise<void>;
    remove(id: number): Promise<void>;
    restore(id: number): Promise<void>;
    revisions(id: number): Promise<RevisionRow[]>;
    restoreRevision(ownerId: number, chapterId: number, revisionId: number): Promise<void>;
  };
  importer: {
    preview(ownerId: number, storyId: number, input: { source: string; mode: string; text: string; files: string[] }): Promise<Candidate[]>;
    commit(ownerId: number, storyId: number, form: FormFields): Promise<number>;
  };
  workbench: {
    state(ownerId: number, storyId: number): Promise<WorkbenchState | null>;
    /** The id of the story a thread belongs to, or null when there is no such thread. */
    threadStory(threadId: number): Promise<number | null>;
    /** The id of the thread a draft belongs to, or null when there is no such draft. */
    draftThread(draftId: number): Promise<number | null>;
    setQuestion(threadId: number, question: string): Promise<void>;
    setGuide(threadId: number, guide: string): Promise<void>;
    /** Sets this thread's point of view (owner-checked): follow the story, the narrator, or a cast member's id. */
    setPov(ownerId: number, threadId: number, choice: 'story' | 'narrator' | number): Promise<void>;
    /** base: the base token the box knows ("<id>.<rev>"; "0": no step yet; null: none sent, refused; undefined: no check); answers the token after the save. */
    saveDraftEdit(draftId: number, text: string, base?: string | null): Promise<{ base: string }>;
    ask(threadId: number, question?: string): Promise<{ answerId: number; generationId: number }>;
    useAsGuide(threadId: number, currentGuide?: string): Promise<{ guide: string }>;
    /** Use as draft: the latest brainstorm answer becomes the next draft version. */
    useAsDraft(threadId: number): Promise<{ draftId: number }>;
    generate(threadId: number, guide?: string): Promise<{ draftId: number; generationId: number }>;
    selectDraft(threadId: number, draftId: number): Promise<void>;
    revert(draftId: number): Promise<void>;
    /** With text, base is the base token the box knows (null: none sent, refused when the text differs). */
    accept(draftId: number, text?: string, base?: string | null): Promise<{ chapterId: number; position: number }>;
  };
  review: {
    /** The review screen of a draft; null when unknown, someone else's, or still being written. */
    state(ownerId: number, draftId: number): Promise<ReviewState | null>;
    check(ownerId: number, draftId: number): Promise<{ checkId: number; generationId: number }>;
    applyPatch(ownerId: number, findingId: number): Promise<void>;
    setKept(ownerId: number, findingId: number, kept: boolean): Promise<void>;
    goBack(ownerId: number, draftId: number, stepId: number): Promise<void>;
    /** The workbench's saveDraftEdit, owner-checked. */
    /** base as workbench.saveDraftEdit (undefined: no check, for engine callers). */
    saveText(ownerId: number, draftId: number, text: string, base?: string | null): Promise<{ base: string }>;
    startRewrite(ownerId: number, draftId: number, input: { from: number; to: number; instruction: string; findingId?: number }): Promise<{ rewriteId: number; generationId: number }>;
    useRewrite(ownerId: number, rewriteId: number): Promise<void>;
    discardRewrite(ownerId: number, rewriteId: number): Promise<void>;
    /** Try again: discard, wait for its generation to stop, start the same run anew with this instruction. */
    retryRewrite(ownerId: number, rewriteId: number, instruction: string): Promise<{ rewriteId: number; generationId: number }>;
    /** One step of the draft rendered (the history's View); null when the draft has no such step. */
    stepView(ownerId: number, draftId: number, stepId: number): Promise<{ id: number; html: string } | null>;
    reworkOf(ownerId: number, chapterId: number): Promise<{ draftId: number } | null>;
    /** The ids of the story's chapters that have an open rework (the storyline's "reworking" badge). */
    reworking(storyId: number): Promise<number[]>;
    openRework(ownerId: number, chapterId: number): Promise<{ draftId: number }>;
    saveRework(ownerId: number, draftId: number, overwrite: boolean): Promise<{ chapterId: number; position: number }>;
    discardRework(ownerId: number, draftId: number): Promise<{ chapterId: number }>;
    accept(ownerId: number, draftId: number): Promise<{ chapterId: number; position: number; storyId: number }>;
  };
  activity: {
    /** The owner's model runs that are pending or streaming, newest first, each with the page where it shows. */
    live(ownerId: number): Promise<LiveRun[]>;
  };
  generations: {
    get(id: number): Promise<GenerationRow | null>;
    requestView(id: number): Promise<{ body: Record<string, unknown>; messages: ChatMessage[]; estimate: number; usage: Usage; cleared: boolean } | null>;
  };
  account: {
    /** Every file of the owner's download (stories as HTML and JSON, characters.json, portraits); see export/everything. */
    exportAll(ownerId: number): Promise<{ name: string; data: Uint8Array }[]>;
  };
  notes: {
    /** The suggestions screen of a story; null when unknown or someone else's. */
    state(ownerId: number, storyId: number): Promise<NotesState | null>;
    suggest(ownerId: number, chapterId: number, replace: boolean): Promise<{ storyId: number; runId: number; generationId: number }>;
    distill(ownerId: number, storyId: number, replace: boolean): Promise<{ runId: number; generationId: number }>;
    /** next: the edited new line (Edit, then apply); omitted = as proposed. */
    apply(ownerId: number, suggestionId: number, next?: string): Promise<void>;
    skip(ownerId: number, suggestionId: number): Promise<void>;
    applyAll(ownerId: number, storyId: number): Promise<{ applied: number; left: number }>;
    restore(ownerId: number, snapshotId: number): Promise<void>;
    /** The chapter an after-Accept/Save offer names, or null (see notes/actions.offer). */
    offer(ownerId: number, storyId: number, chapterId: number): Promise<{ chapterId: number; number: number } | null>;
  };
  /** The editor's suggestions for the cast's four texts (castsuggest/); every method is owner-checked (404) first. */
  castSuggestions: {
    /** The Cast page's "From the chapters" block. */
    state(ownerId: number, storyId: number): Promise<CastSuggestState>;
    /** Starts a run that reads the newest chapter; replace: start over undecided suggestions. */
    suggest(ownerId: number, storyId: number, replace: boolean): Promise<{ runId: number; generationId: number }>;
    /** Starts a run that reads every chapter; replace as for suggest. */
    distill(ownerId: number, storyId: number, replace: boolean): Promise<{ runId: number; generationId: number }>;
    /** Stops the story's live cast run, if any. */
    stop(ownerId: number, storyId: number): Promise<void>;
    apply(ownerId: number, suggestionId: number): Promise<void>;
    skip(ownerId: number, suggestionId: number): Promise<void>;
    applyAll(ownerId: number, storyId: number): Promise<{ applied: number; left: number }>;
    /** Puts one character's four texts back to a snapshot (snapshotting them first). */
    restore(ownerId: number, snapshotId: number): Promise<void>;
    /** Adds a proposed person to the cast: the library character of that name, else a new one with the drafted sheet. */
    addPerson(ownerId: number, personId: number): Promise<{ characterId: number }>;
    skipPerson(ownerId: number, personId: number): Promise<void>;
  };
  /** Chapter summaries (summaries/): what the writer gets in place of older chapters; every method is owner-checked (404) first. */
  summaries: {
    /** Where the story stands: the switch, the window, how many older chapters have a summary, and the live run. */
    standing(ownerId: number, storyId: number): Promise<SummaryStanding>;
    /** One chapter's summary, whether it is out of date, and its newest run. */
    forChapter(ownerId: number, chapterId: number): Promise<ChapterSummary>;
    /** Sets the switch and how many chapters stay in full (1 to 50). Starts nothing. */
    setOptions(ownerId: number, storyId: number, options: { on: boolean; full: number }): Promise<void>;
    /** Asks the editor for one chapter's summary. */
    write(ownerId: number, chapterId: number): Promise<{ generationId: number }>;
    /** Works through the chapters without a summary, oldest first; null when none lacks one. */
    catchUp(ownerId: number, storyId: number): Promise<{ generationId: number } | null>;
    /** Stops the story's live summary runs. */
    stop(ownerId: number, storyId: number): Promise<void>;
    /** Saves a summary edited by hand (blank removes it). */
    save(ownerId: number, chapterId: number, text: string): Promise<void>;
  };
  /** The story map (storymap/): facts per chapter and named themes drawn from them; every method is owner-checked (404) first. */
  storymap: {
    /** The map page's view: the standing, the chapters with their facts, the themes and the always-present cast. */
    view(ownerId: number, storyId: number): Promise<MapView>;
    /** Starts reading the chapters that are new or changed, then naming the themes; null when there is nothing to draw. */
    draw(ownerId: number, storyId: number): Promise<{ generationId: number } | null>;
    /** Reads every chapter again (the stored facts stay drawn until replaced), then names the themes. */
    redraw(ownerId: number, storyId: number): Promise<{ generationId: number } | null>;
    /** Stops the story's live map run. */
    stop(ownerId: number, storyId: number): Promise<void>;
  };
}

/**
 * Runs an engine call (synchronous, or one returning a promise) and returns its result as a promise; a throw becomes a rejection.
 * @param fn the call
 */
async function run<T>(fn: () => Promise<T> | T): Promise<T> {
  return fn();
}

/**
 * Builds the facade over an open database.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 */
export function createData(db: Database, env: Env): Data {
  return {
    connections: {
      list: () => run(() => services.maskedConnections(db)),
      get: (id) => run(() => connectionsRepo.get(db, id)),
      save: (form) => run(() => services.saveConnection(db, form)),
      remove: (id) => run(() => services.deleteConnection(db, id)),
      test: (id) => run(() => services.testConnection(db, env, id)),
      saveAndTest: (form) => run(() => services.saveAndTestConnection(db, env, form)),
      status: (id) => run(() => services.connectionStatus(db, id)),
      testModel: (id, model) => run(() => services.testModel(db, env, id, model)),
      models: (connectionId) => run(() => services.listModelsFor(db, env, connectionId)),
    },
    stories: {
      list: (ownerId) => run(() => storiesRepo.list(db, ownerId)),
      cards: (ownerId) => run(() => storiesRepo.cards(db, ownerId)),
      card: (ownerId, id) => run(() => storiesRepo.card(db, ownerId, id)),
      get: (ownerId, id) => run(() => storiesRepo.get(db, ownerId, id)),
      create: (ownerId, form) => run(() => services.createStory(db, ownerId, form)),
      saveField: (ownerId, storyId, field, value) => run(() => services.saveStoryField(db, ownerId, storyId, field, value)),
      appendToPad: (ownerId, storyId, text, chapter) => run(() => services.appendToPad(db, ownerId, storyId, text, chapter)),
      remove: (ownerId, storyId) => run(() => services.deleteStory(db, ownerId, storyId)),
      picture: (ownerId, storyId) => run(() => storyPicture.get(db, ownerId, storyId)),
      pictureInfo: (ownerId, storyId) => run(() => storyPicture.info(db, ownerId, storyId)),
      setPicture: (ownerId, storyId, input) => run(() => storyPicture.set(db, ownerId, storyId, input)),
      setPicturePosition: (ownerId, storyId, position) => run(() => storyPicture.setPosition(db, ownerId, storyId, position)),
      removePicture: (ownerId, storyId) => run(() => storyPicture.remove(db, ownerId, storyId)),
    },
    characters: {
      list: (ownerId) => run(() => characterService.list(db, ownerId)),
      get: (ownerId, id) => run(() => characterService.get(db, ownerId, id)),
      create: (ownerId, name) => run(() => characterService.create(db, ownerId, name)),
      saveField: (ownerId, id, field, value) => run(() => characterService.saveField(db, ownerId, id, field, value)),
      setTags: (ownerId, id, tags) => run(() => characterService.setTags(db, ownerId, id, tags)),
      allTags: (ownerId) => run(() => characterService.allTags(db, ownerId)),
      setPicture: (ownerId, id, file, galleryId) => run(() => characterService.setPicture(db, ownerId, id, file, galleryId)),
      picture: (ownerId, id) => run(() => characterService.picture(db, ownerId, id)),
      gallery: (ownerId, id) => run(() => galleryService.list(db, ownerId, id)),
      addGalleryPicture: (ownerId, id, picture, thumb) => run(() => galleryService.add(db, ownerId, id, picture, thumb)),
      removeGalleryPicture: (ownerId, id, pictureId) => run(() => galleryService.remove(db, ownerId, id, pictureId)),
      galleryPicture: (ownerId, id, pictureId, which) => run(() => galleryService.bytes(db, ownerId, id, pictureId, which)),
      remove: (ownerId, id) => run(() => characterService.remove(db, ownerId, id)),
      importCard: (ownerId, card, picture, storyId) => run(() => characterService.importCard(db, ownerId, card, picture, storyId)),
      starters: (ownerId) => run(() => characterService.starterCards(db, ownerId, offeredStarters(env, trialOf(db) !== null))),
      addStarter: (ownerId, slug, portrait) =>
        run(() => {
          const starter = offeredStarter(env, slug, trialOf(db) !== null);
          return starter ? characterService.addStarter(db, ownerId, starter, portrait) : null;
        }),
      starterOffered: (slug) => run(() => offeredStarter(env, slug, trialOf(db) !== null) !== null),
    },
    builder: {
      startSheet: (ownerId, description, draftId) => run(() => builder.startSheet(db, env, ownerId, description, draftId)),
      startExpansion: (ownerId, characterId, note) => run(() => builder.startExpansion(db, env, ownerId, characterId, note)),
      draft: (ownerId, draftId) => run(() => builder.draft(db, ownerId, draftId)),
      openDrafts: (ownerId) => run(() => builder.openDrafts(db, ownerId)),
      createFromDraft: (ownerId, draftId, sheet) => run(() => builder.createFromDraft(db, ownerId, draftId, sheet)),
      expansion: (ownerId, characterId) => run(() => builder.expansion(db, ownerId, characterId)),
      applyExpansion: (ownerId, draftId, use) => run(() => builder.applyExpansion(db, ownerId, draftId, use)),
      discardDraft: (ownerId, draftId) => run(() => builder.discardDraft(db, ownerId, draftId)),
      stopDraft: (ownerId, draftId) => run(() => builder.stopDraft(db, ownerId, draftId)),
    },
    pictures: {
      settings: () => run(() => pictureSettings.get(db)),
      defaultStyle: () => run(() => DEFAULT_PICTURE_STYLE),
      defaultSceneStyle: () => run(() => DEFAULT_SCENE_STYLE),
      saveSettings: (form) => run(() => pictureSettings.save(db, picturePatchOf(form))),
      state: (ownerId, characterId) => run(() => picturesEngine.state(db, ownerId, characterId)),
      generate: (ownerId, characterId, prompt) => run(() => picturesEngine.startPictureRun(db, env, ownerId, characterId, prompt)),
      candidate: (ownerId, characterId) => run(() => picturesEngine.candidate(db, ownerId, characterId)),
      discard: (ownerId, draftId) => run(() => picturesEngine.discard(db, ownerId, draftId)),
      stop: (ownerId, draftId) => run(() => picturesEngine.stop(db, ownerId, draftId)),
    },
    storyPictures: {
      state: (ownerId, storyId) => run(() => storyPicturesEngine.state(db, ownerId, storyId)),
      start: (ownerId, storyId) => run(() => storyPicturesEngine.start(db, env, ownerId, storyId)),
      stop: (ownerId, draftId) => run(() => storyPicturesEngine.stop(db, ownerId, draftId)),
      discard: (ownerId, draftId) => run(() => storyPicturesEngine.discard(db, ownerId, draftId)),
      candidate: (ownerId, storyId) => run(() => storyPicturesEngine.candidate(db, ownerId, storyId)),
    },
    guide: {
      progress: (ownerId) => run(() => guideProgress(db, ownerId)),
    },
    trial: {
      status: () => run(() => trialStatus(db)),
    },
    plan: {
      state: (ownerId, storyId) => run(() => planActions.state(db, env, ownerId, storyId)),
      addChapter: (ownerId, storyId) => run(() => planActions.addChapter(db, ownerId, storyId)),
      saveChapter: (ownerId, id, field, value) => run(() => planActions.saveChapter(db, ownerId, id, field, value)),
      moveChapter: (ownerId, id, dir) => run(() => planActions.moveChapter(db, ownerId, id, dir)),
      removeChapter: (ownerId, id) => run(() => planActions.removeChapter(db, ownerId, id)),
      ask: (ownerId, storyId, input) => run(() => planActions.ask(db, env, ownerId, storyId, input)),
      takeDirection: (ownerId, id) => run(() => planActions.takeDirection(db, ownerId, id)),
      addBeat: (ownerId, id, c, b, target) => run(() => planActions.addBeat(db, ownerId, id, c, b, target)),
      addDirectionChapter: (ownerId, id, c) => run(() => planActions.addDirectionChapter(db, ownerId, id, c)),
      removeBeat: (ownerId, id, c, b) => run(() => planActions.removeBeat(db, ownerId, id, c, b)),
      removeDirectionChapter: (ownerId, id, c) => run(() => planActions.removeDirectionChapter(db, ownerId, id, c)),
      dismissDirection: (ownerId, id) => run(() => planActions.dismissDirection(db, ownerId, id)),
      dismissRun: (ownerId, storyId, runId) => run(() => planActions.dismissRun(db, ownerId, storyId, runId)),
      stopAsk: (ownerId, storyId) => run(() => planActions.stopAsk(db, ownerId, storyId)),
      useReplyAsDraft: (ownerId, storyId) => run(() => planActions.useReplyAsDraft(db, ownerId, storyId)),
      useInGuide: (ownerId, storyId, planChapterId, currentGuide) => run(() => planActions.useInGuide(db, ownerId, storyId, planChapterId, currentGuide)),
      ideas: (ownerId, storyId) => run(() => planActions.ideas(db, env, ownerId, storyId)),
      guideAddBeat: (ownerId, storyId, id, c, b, currentGuide) => run(() => planActions.guideAddBeat(db, ownerId, storyId, id, c, b, currentGuide)),
      guideAddChapter: (ownerId, storyId, id, c, currentGuide) => run(() => planActions.guideAddChapter(db, ownerId, storyId, id, c, currentGuide)),
      guideRemoveBeat: (ownerId, storyId, id, c, b, currentGuide) => run(() => planActions.guideRemoveBeat(db, ownerId, storyId, id, c, b, currentGuide)),
    },
    cast: {
      list: (ownerId, storyId) => run(() => castService.list(db, ownerId, storyId)),
      add: (ownerId, storyId, characterId) => run(() => castService.add(db, ownerId, storyId, characterId)),
      remove: (ownerId, storyId, characterId) => run(() => castService.remove(db, ownerId, storyId, characterId)),
      setLayer: (ownerId, storyId, characterId, layer) => run(() => castService.setLayer(db, ownerId, storyId, characterId, layer)),
      setPov: (ownerId, storyId, characterId) => run(() => castService.setPov(db, ownerId, storyId, characterId)),
    },
    editor: {
      global: () => run(() => editorSettings.global(db)),
      forStory: (ownerId, storyId) => run(() => (storiesRepo.get(db, ownerId, storyId) ? { override: editorSettings.override(db, storyId), effective: editorSettings.effective(db, storyId) } : null)),
      setOverride: (ownerId, storyId, on) => run(() => services.setEditorOverride(db, ownerId, storyId, on)),
      save: (ownerId, storyId, form) => run(() => services.saveEditorSettings(db, env, ownerId, storyId, form)),
    },
    writer: {
      global: () => run(() => writerSettings.global(db)),
      forStory: (ownerId, storyId) => run(() => (storiesRepo.get(db, ownerId, storyId) ? { override: writerSettings.override(db, storyId), effective: writerSettings.effective(db, storyId) } : null)),
      setOverride: (ownerId, storyId, on) => run(() => services.setWriterOverride(db, ownerId, storyId, on)),
      save: (ownerId, storyId, form) => run(() => services.saveWriterSettings(db, env, ownerId, storyId, form)),
    },
    chapters: {
      get: (id) => run(() => chaptersRepo.get(db, id)),
      list: (storyId) => run(() => chaptersRepo.list(db, storyId)),
      trashed: (storyId) => run(() => chaptersRepo.trashed(db, storyId)),
      save: (ownerId, chapterId, body) => run(() => services.saveChapter(db, ownerId, chapterId, body)),
      move: (id, direction) => run(() => chaptersRepo.move(db, id, direction)),
      moveTo: (id, position) => run(() => chaptersRepo.moveTo(db, id, position)),
      remove: (id) => run(() => services.removeChapter(db, id)),
      restore: (id) => run(() => chaptersRepo.restore(db, id)),
      revisions: (id) => run(() => chaptersRepo.revisions(db, id)),
      restoreRevision: (ownerId, chapterId, revisionId) => run(() => services.restoreRevision(db, ownerId, chapterId, revisionId)),
    },
    importer: {
      preview: (ownerId, storyId, input) => run(() => services.importPreview(db, ownerId, storyId, input)),
      commit: (ownerId, storyId, form) => run(() => services.importCommit(db, ownerId, storyId, form)),
    },
    workbench: {
      state: (ownerId, storyId) => run(() => actions.workbenchState(db, ownerId, storyId)),
      threadStory: (threadId) => run(() => threadsRepo.get(db, threadId)?.story_id ?? null),
      draftThread: (draftId) => run(() => draftsRepo.get(db, draftId)?.thread_id ?? null),
      setQuestion: (threadId, question) => run(() => actions.setQuestion(db, threadId, question)),
      setGuide: (threadId, guide) => run(() => actions.setGuide(db, threadId, guide)),
      setPov: (ownerId, threadId, choice) => run(() => actions.setPov(db, ownerId, threadId, choice)),
      saveDraftEdit: (draftId, text, base) => run(() => actions.saveDraftEdit(db, draftId, text, base)),
      ask: (threadId, question) => run(() => actions.ask(db, env, threadId, question)),
      useAsGuide: (threadId, currentGuide) => run(() => actions.guideFromAnswer(db, threadId, currentGuide)),
      useAsDraft: (threadId) => run(() => actions.draftFromAnswer(db, threadId)),
      generate: (threadId, guide) => run(() => actions.generate(db, env, threadId, guide)),
      selectDraft: (threadId, draftId) => run(() => actions.selectDraft(db, threadId, draftId)),
      revert: (draftId) => run(() => actions.revertDraft(db, draftId)),
      accept: (draftId, text, base) =>
        run(() => {
          const accepted = actions.accept(db, draftId, text, base);
          summaryActions.afterAccept(db, env, accepted.chapterId);
          return accepted;
        }),
    },
    review: {
      state: (ownerId, draftId) => run(() => review.state(db, env, ownerId, draftId)),
      check: (ownerId, draftId) => run(() => review.check(db, env, ownerId, draftId)),
      applyPatch: (ownerId, findingId) => run(() => review.applyPatch(db, ownerId, findingId)),
      setKept: (ownerId, findingId, kept) => run(() => review.setKept(db, ownerId, findingId, kept)),
      goBack: (ownerId, draftId, stepId) => run(() => review.goBack(db, ownerId, draftId, stepId)),
      saveText: (ownerId, draftId, text, base) => run(() => review.saveText(db, ownerId, draftId, text, base)),
      startRewrite: (ownerId, draftId, input) => run(() => review.startRewrite(db, env, ownerId, draftId, input)),
      useRewrite: (ownerId, rewriteId) => run(() => review.useRewrite(db, ownerId, rewriteId)),
      discardRewrite: (ownerId, rewriteId) => run(() => review.discardRewrite(db, ownerId, rewriteId)),
      retryRewrite: (ownerId, rewriteId, instruction) => run(() => review.retryRewrite(db, env, ownerId, rewriteId, instruction)),
      stepView: (ownerId, draftId, stepId) => run(() => review.stepView(db, ownerId, draftId, stepId)),
      reworkOf: (ownerId, chapterId) => run(() => review.reworkOf(db, ownerId, chapterId)),
      reworking: (storyId) => run(() => threadsRepo.reworkingChapterIds(db, storyId)),
      openRework: (ownerId, chapterId) => run(() => review.openRework(db, ownerId, chapterId)),
      saveRework: (ownerId, draftId, overwrite) => run(() => review.saveRework(db, ownerId, draftId, overwrite)),
      discardRework: (ownerId, draftId) => run(() => review.discardRework(db, ownerId, draftId)),
      accept: (ownerId, draftId) =>
        run(() => {
          const accepted = review.accept(db, ownerId, draftId);
          summaryActions.afterAccept(db, env, accepted.chapterId);
          return accepted;
        }),
    },
    activity: {
      live: (ownerId) => run(() => liveRuns(db, ownerId)),
    },
    generations: {
      get: (id) => run(() => getGeneration(db, id)),
      requestView: (id) => run(() => services.requestView(db, id)),
    },
    account: {
      exportAll: (ownerId) => run(() => everything(db, ownerId)),
    },
    notes: {
      state: (ownerId, storyId) => run(() => notes.state(db, env, ownerId, storyId)),
      suggest: (ownerId, chapterId, replace) => run(() => notes.suggest(db, env, ownerId, chapterId, replace)),
      distill: (ownerId, storyId, replace) => run(() => notes.distill(db, env, ownerId, storyId, replace)),
      apply: (ownerId, suggestionId, next) => run(() => notes.apply(db, ownerId, suggestionId, next)),
      skip: (ownerId, suggestionId) => run(() => notes.skip(db, ownerId, suggestionId)),
      applyAll: (ownerId, storyId) => run(() => notes.applyAll(db, ownerId, storyId)),
      restore: (ownerId, snapshotId) => run(() => notes.restore(db, ownerId, snapshotId)),
      offer: (ownerId, storyId, chapterId) => run(() => notes.offer(db, ownerId, storyId, chapterId)),
    },
    castSuggestions: {
      state: (ownerId, storyId) => run(() => castSuggest.state(db, ownerId, storyId)),
      suggest: (ownerId, storyId, replace) => run(() => castSuggest.suggest(db, env, ownerId, storyId, replace)),
      distill: (ownerId, storyId, replace) => run(() => castSuggest.distill(db, env, ownerId, storyId, replace)),
      stop: (ownerId, storyId) => run(() => castSuggest.stop(db, ownerId, storyId)),
      apply: (ownerId, suggestionId) => run(() => castSuggest.apply(db, ownerId, suggestionId)),
      skip: (ownerId, suggestionId) => run(() => castSuggest.skip(db, ownerId, suggestionId)),
      applyAll: (ownerId, storyId) => run(() => castSuggest.applyAll(db, ownerId, storyId)),
      restore: (ownerId, snapshotId) => run(() => castSuggest.restore(db, ownerId, snapshotId)),
      addPerson: (ownerId, personId) => run(() => castSuggest.addPerson(db, ownerId, personId)),
      skipPerson: (ownerId, personId) => run(() => castSuggest.skipPerson(db, ownerId, personId)),
    },
    summaries: {
      standing: (ownerId, storyId) => run(() => summaryActions.standing(db, ownerId, storyId)),
      forChapter: (ownerId, chapterId) => run(() => summaryActions.forChapter(db, ownerId, chapterId)),
      setOptions: (ownerId, storyId, options) => run(() => summaryActions.setOptions(db, ownerId, storyId, options)),
      write: (ownerId, chapterId) => run(() => summaryActions.write(db, env, ownerId, chapterId)),
      catchUp: (ownerId, storyId) => run(() => summaryActions.catchUp(db, env, ownerId, storyId)),
      stop: (ownerId, storyId) => run(() => summaryActions.stop(db, ownerId, storyId)),
      save: (ownerId, chapterId, text) => run(() => summaryActions.save(db, ownerId, chapterId, text)),
    },
    storymap: {
      view: (ownerId, storyId) => run(() => storymapActions.view(db, ownerId, storyId)),
      draw: (ownerId, storyId) => run(() => storymapActions.draw(db, env, ownerId, storyId)),
      redraw: (ownerId, storyId) => run(() => storymapActions.redraw(db, env, ownerId, storyId)),
      stop: (ownerId, storyId) => run(() => storymapActions.stop(db, ownerId, storyId)),
    },
  };
}

/**
 * Reads the picture settings form: a typed model wins over the listed one; a blank connection or model clears it.
 * @param form the posted form
 */
function picturePatchOf(form: FormData): PictureSettingsPatch {
  const text = (key: string): string | undefined => {
    const value = form.get(key);
    return typeof value === 'string' ? value : undefined;
  };
  const patch: PictureSettingsPatch = {};
  const connection = text('connection_id');
  if (connection !== undefined) patch.connectionId = connection.trim() === '' ? null : Number(connection);
  const model = text('model');
  const custom = text('model_custom');
  if (model !== undefined || custom !== undefined) patch.model = custom?.trim() || model?.trim() || '';
  const size = text('size');
  if (size !== undefined) patch.size = size as PictureSize;
  const style = text('style');
  if (style !== undefined) patch.style = style;
  const sceneStyle = text('sceneStyle');
  if (sceneStyle !== undefined) patch.sceneStyle = sceneStyle;
  return patch;
}

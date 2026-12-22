/*
 * What a form action answers, as both sides see it: the refusal `refuse` produces, the place on the page it belongs to
 * (its scope), and the notice a success shows. The server answers through #lib/server/respond, the browser reads the
 * answer through #lib/client/results.svelte; both name the same types, so a scope spelled wrong on either side does not
 * compile.
 *
 * Each page's scopes are declared once, here: a union of the fixed names, plus a function for each parameterised one
 * (a card's scope carries its id). A new place to show a refusal is one more name in its page's union.
 */

/** A link that helps fix a refusal. */
export type RefusalLink = { href: string; label: string };

/**
 * A code the page acts on: 'chapter-changed' (saving a rework would overwrite a newer chapter text, so the page offers
 * to overwrite) or 'pending' (a notes or cast run would replace undecided suggestions, so the page asks to start again).
 */
export type RefusalCode = 'chapter-changed' | 'pending';

/**
 * A refused action as the page receives it: the text shown to the user, the form field it belongs to, a link that helps,
 * a code the page acts on (with 'pending', how many are undecided), and the scope: the place on the page that shows it.
 */
export type Refusal<S extends string = Scope> = { error: string; field?: string; link?: RefusalLink; code?: RefusalCode; count?: number; scope: S };

/** The part of a refusal a block shows: its text and its link. */
export type RefusalView = { error: string; link?: RefusalLink };

/** The notice a successful action shows as a toast, under the one key `notice` of its answer. */
export type Notice = { message: string; category: 'success' | 'error' | 'info' };

/** A successful answer that carries a notice. */
export type Noticed = { ok: true; notice: Notice };

// --- the scopes of each page --------------------------------------------------------------------------------------

/**
 * The story page (/stories/[id]): the storyline (shown on every page with a storyline), the brainstorm block, the
 * planned line, the guide, the draft card, the point of view, the idea pad, and the Ideas tab (its ask and directions).
 */
export type WorkbenchScope = 'storyline' | 'brainstorm' | 'planned' | 'guide' | 'draft' | 'pov' | 'pad' | 'ideas';

/**
 * A finding card on the review screen.
 * @param id the finding
 */
export const findingScope = (id: number) => `finding-${id}` as const;

/** The review screen (/review/[id]): the bar, the rewrite (preview or selection bar), the history and each finding card. */
export type ReviewScope = 'bar' | 'rewrite' | 'history' | ReturnType<typeof findingScope>;

/**
 * A suggestion card on the suggestions screen.
 * @param id the suggestion
 */
export const suggestionScope = (id: number) => `suggestion-${id}` as const;

/**
 * The scope of one proposed person's card on the Cast page.
 * @param id the proposed person
 */
export const personScope = (id: number) => `person-${id}` as const;

/** The suggestions screen (/stories/[id]/notes): the run panel, the cards as a whole, the history and each card. */
export type NotesScope = 'run' | 'cards' | 'history' | ReturnType<typeof suggestionScope>;

/** The plan (/stories/[id]/plan): the asks' bar, and the outline with the directions. */
export type PlanScope = 'plan' | 'ask';

/** A chapter's page (/chapters/[id]): the Rework button and the rework callout. */
export type ChapterScope = 'rework' | 'summary';

/**
 * The cast (/stories/[id]/cast): the picker, a member's panel, the story's point of view, and the "From the chapters"
 * block's run buttons, its cards as a whole, its history, each card (suggestionScope, as on the notes screen) and each
 * proposed person's card (personScope).
 */
export type CastScope = 'picker' | 'member' | 'pov' | 'run' | 'cards' | 'history' | ReturnType<typeof suggestionScope> | ReturnType<typeof personScope>;

/** The import (/stories/[id]/import): the pasted-text card, the chat card and the review table. */
export type ImportScope = 'text' | 'chat' | 'commit';

/** The story map (/stories/[id]/map): drawing and stopping the map's runs. */
export type MapScope = 'map';

/** The trash (/stories/[id]/trash). */
export type TrashScope = 'trash';

/** The new-character page (/characters/new): the description, Draft again, Create, Discard and Stop. */
export type NewCharacterScope = 'draft' | 'again' | 'create' | 'discard' | 'stop';

/** A character's sheet (/characters/[id]): the expansion's actions and the picture. */
export type CharacterScope = 'expand' | 'applyExpansion' | 'discardExpansion' | 'stopExpansion' | 'picture';

/** A story's settings page (/stories/[id]/settings): the story picture's make, stop and discard, and Delete story. */
export type StorySettingsScope = 'picture' | 'delete';

/** A story's Writer page (/stories/[id]/writer): the Older chapters card's options and its summary runs (the Banned phrases box autosaves and shows its own refusal). */
export type WriterScope = 'older' | 'summaries';

/**
 * A connection card's edit form on the Connections tab.
 * @param id the connection
 */
export const connectionScope = (id: number) => `conn-${id}` as const;

/**
 * A connection card's test result area on the Connections tab.
 * @param id the connection
 */
export const testScope = (id: number) => `test-${id}` as const;

/**
 * The settings tabs: the add form and Delete of Connections, each card's edit form and test area, and the Writer,
 * Editor and Pictures cards.
 */
export type SettingsScope = 'new' | 'delete' | ReturnType<typeof connectionScope> | ReturnType<typeof testScope> | 'writer' | 'editor' | 'pictures';

/** Every scope of every page. */
export type Scope = WorkbenchScope | ReviewScope | NotesScope | PlanScope | ChapterScope | CastScope | ImportScope | TrashScope | NewCharacterScope | CharacterScope | StorySettingsScope | WriterScope | MapScope | SettingsScope;

/**
 * The refusal in an applied form result (page.form, or a page's form prop) when it belongs to the given scope, else
 * null. Name the page's scope type when calling (`refusalIn<TrashScope>(form, 'trash')`): without it no scope is
 * accepted. Extra values the action sends back with its refusal (typed values to keep) are typed by X.
 * @param form the applied form result, or anything else
 * @param scope where the caller shows the refusal
 */
export function refusalIn<S extends Scope = never, X extends object = {}>(form: unknown, scope: NoInfer<S>): (Refusal<S> & Partial<X>) | null {
  if (!isRefusal(form)) return null;
  return form.scope === scope ? (form as Refusal<S> & Partial<X>) : null;
}

/**
 * Whether a value is a refusal: an object with the text to show and a scope.
 * @param v anything
 */
export function isRefusal(v: unknown): v is Refusal<string> {
  return typeof v === 'object' && v !== null && typeof (v as { error?: unknown }).error === 'string' && typeof (v as { scope?: unknown }).scope === 'string';
}

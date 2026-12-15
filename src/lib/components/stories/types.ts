/** What the new-story form action returns when it refuses: the message, the typed title, the picked ids and the new names. */
export type NewStoryForm = { error?: string; field?: string; values?: { title: string; characters: string[]; newCharacter: string[] } } | null;

/** A library character as the New story form offers her. */
export type LibraryPick = { id: number; name: string; pictureVersion: number };

/** How the Stories page lays out its cards: one wide row per story, or posters two to a row. */
export type StoriesView = 'rows' | 'posters';

/** The `localStorage` key the choice is kept under; `src/app.html` reads the same key before the first paint. */
export const STORIES_VIEW_KEY = 'openquire.stories.view';

/** The stored view: 'posters' when that was chosen, 'rows' when nothing (or something unknown) is stored or storage is unavailable. */
export function storedView(): StoriesView {
  try {
    return localStorage.getItem(STORIES_VIEW_KEY) === 'posters' ? 'posters' : 'rows';
  } catch {
    return 'rows';
  }
}

/**
 * Stores a view ('rows', the default, clears it) and applies it as `<html data-stories-view>`, which the Stories page's
 * styles follow. A view that cannot be stored is still applied.
 * @param view the view to show
 */
export function applyView(view: StoriesView): void {
  try {
    if (view === 'rows') localStorage.removeItem(STORIES_VIEW_KEY);
    else localStorage.setItem(STORIES_VIEW_KEY, view);
  } catch {
    // not remembered, still applied
  }
  if (view === 'rows') delete document.documentElement.dataset.storiesView;
  else document.documentElement.dataset.storiesView = view;
}

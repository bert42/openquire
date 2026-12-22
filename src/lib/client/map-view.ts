/** How a story's map is drawn: the tension curve (the default), or the night-sky constellation. */
export type MapView = 'journey' | 'sky';

/** The `localStorage` key the choice is kept under; journey, the default, clears it. */
export const MAP_VIEW_KEY = 'openquire.map.view';

/**
 * The stored view: 'sky' when that was chosen, 'journey' when nothing (or something unknown) is stored or storage is
 * unavailable.
 */
export function readMapView(): MapView {
  try {
    return localStorage.getItem(MAP_VIEW_KEY) === 'sky' ? 'sky' : 'journey';
  } catch {
    return 'journey';
  }
}

/**
 * Stores a view ('journey', the default, clears it) and applies it as `<html data-map-view>`. A view that cannot be
 * stored is still applied.
 * @param view the view to show
 */
export function applyMapView(view: MapView): void {
  try {
    if (view === 'journey') localStorage.removeItem(MAP_VIEW_KEY);
    else localStorage.setItem(MAP_VIEW_KEY, view);
  } catch {
    // not remembered, still applied
  }
  if (view === 'journey') delete document.documentElement.dataset.mapView;
  else document.documentElement.dataset.mapView = view;
}

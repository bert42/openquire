/** One notification. */
export type Toast = { message: string; category: 'success' | 'error' | 'info' };

/** How long a toast stays on screen, in milliseconds. */
export const TOAST_MS = 3000;

const KEY = 'openquire:toasts';
const CATEGORIES = ['success', 'error', 'info'];
const listeners = new Set<(t: Toast) => void>();
let unseen: Toast[] = [];

/**
 * Shows a toast through the mounted Toaster; held until one mounts if there is none yet.
 * @param t message and category
 */
export function toast(t: Toast): void {
  if (listeners.size === 0) {
    unseen.push(t);
    return;
  }
  for (const fn of listeners) fn(t);
}

/**
 * Subscribes to toasts (the Toaster does); toasts held while nobody listened are delivered first.
 * @param fn receives each toast
 * @returns the unsubscribe function
 */
export function onToast(fn: (t: Toast) => void): () => void {
  listeners.add(fn);
  const held = unseen;
  unseen = [];
  for (const t of held) fn(t);
  return () => listeners.delete(fn);
}

/**
 * Keeps a toast across a page reload or navigation (sessionStorage) and shows it once the next page has loaded.
 * Without sessionStorage it is shown at once.
 * @param t message and category
 */
export function toastAfterReload(t: Toast): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify([...readPending(), t]));
  } catch {
    toast(t);
  }
}

/** Reads the stored toasts, dropping a corrupt entry and malformed items. */
function readPending(): Toast[] {
  try {
    const raw = sessionStorage.getItem(KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];
    return list.filter(
      (t): t is Toast => !!t && typeof t.message === 'string' && t.message !== '' && CATEGORIES.includes(t.category),
    );
  } catch {
    return [];
  }
}

/** Takes the toasts kept by toastAfterReload: returns them in order and clears the store. */
export function takePending(): Toast[] {
  const list = readPending();
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
  return list;
}

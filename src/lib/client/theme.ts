/** The three theme modes the toggle cycles through. */
export type ThemeMode = 'light' | 'dark' | 'system';

const KEY = 'themeMode';
const NEXT: Record<ThemeMode, ThemeMode> = { light: 'dark', dark: 'system', system: 'light' };
const NAME: Record<ThemeMode, string> = { light: 'Light', dark: 'Dark', system: 'System' };
const ICON: Record<ThemeMode, string> = { light: '☀', dark: '☾', system: '◐' };

/**
 * The mode a click on the toggle switches to.
 * @param m current mode
 */
export function nextMode(m: ThemeMode): ThemeMode {
  return NEXT[m];
}

/**
 * Tooltip and aria-label of the toggle: the current mode and what a click does.
 * @param m current mode
 */
export function labelFor(m: ThemeMode): string {
  return `Theme: ${NAME[m]} (click for ${NAME[NEXT[m]]})`;
}

/**
 * The glyph shown on the toggle for a mode.
 * @param m current mode
 */
export function iconFor(m: ThemeMode): string {
  return ICON[m];
}

/** Whether the OS currently prefers a dark colour scheme. */
export function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** The stored mode: 'light' or 'dark', or 'system' when nothing (or something unknown) is stored or storage is unavailable. */
export function storedMode(): ThemeMode {
  try {
    const m = localStorage.getItem(KEY);
    return m === 'light' || m === 'dark' ? m : 'system';
  } catch {
    return 'system';
  }
}

/**
 * Stores a mode ('system' clears it) and applies it to `<html class="dark">`. A mode that cannot be stored is still applied.
 * @param m mode to apply
 */
export function applyMode(m: ThemeMode): void {
  try {
    if (m === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, m);
  } catch {
    // not remembered, still applied
  }
  document.documentElement.classList.toggle('dark', m === 'dark' || (m === 'system' && systemPrefersDark()));
}

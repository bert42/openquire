import { GlobalRegistrator } from '@happy-dom/global-registrator';

/** Starts a happy-dom window on the page URL; pair with stopDom() so other test files get Bun's own globals back. */
export function startDom(): void {
  GlobalRegistrator.register({ url: 'http://127.0.0.1:4399/' });
}

/** Tears down the happy-dom globals installed by startDom(). */
export async function stopDom(): Promise<void> {
  await GlobalRegistrator.unregister();
}

/**
 * Makes prefers-color-scheme report dark or light.
 * @param isDark whether the OS prefers dark
 */
export function systemPrefers(isDark: boolean): void {
  window.matchMedia = ((q: string) => ({
    matches: q.includes('dark') && isDark,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
}

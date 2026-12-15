import type { ActionReturn } from 'svelte/action';

/**
 * Svelte action: Cmd+Enter (Ctrl+Enter elsewhere) in the element runs an action, such as Ask or Generate, instead of
 * typing a newline.
 * @param node the field
 * @param run what the shortcut does
 */
export function modEnter(node: HTMLElement, run: () => void): ActionReturn<() => void> {
  let current = run;
  /** Runs the action on Cmd/Ctrl+Enter. */
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
    e.preventDefault();
    current();
  };
  node.addEventListener('keydown', onKey);
  return {
    update(next) {
      current = next;
    },
    destroy() {
      node.removeEventListener('keydown', onKey);
    },
  };
}

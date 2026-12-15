/** What the confirm dialog shows right now; ConfirmDialog renders it. */
export const confirmState = $state({ open: false, text: '', title: 'Are you sure?', ok: 'Confirm' });

let pending: ((answer: boolean) => void) | null = null;

/**
 * Asks the user to confirm something in the styled dialog (instead of window.confirm).
 * Resolves true on the confirm button, false on Cancel, Esc, a click outside the dialog, or when a newer question replaces this one.
 * @param text the question
 * @param opts optional dialog title (default "Are you sure?") and confirm button label (default "Confirm")
 */
export function confirm(text: string, opts: { title?: string; ok?: string } = {}): Promise<boolean> {
  pending?.(false);
  confirmState.text = text;
  confirmState.title = opts.title ?? 'Are you sure?';
  confirmState.ok = opts.ok ?? 'Confirm';
  confirmState.open = true;
  return new Promise<boolean>((resolve) => {
    pending = resolve;
  });
}

/**
 * Closes the dialog and settles the waiting question.
 * @param answer true to confirm, false to cancel
 */
export function answerConfirm(answer: boolean): void {
  const resolve = pending;
  pending = null;
  confirmState.open = false;
  resolve?.(answer);
}

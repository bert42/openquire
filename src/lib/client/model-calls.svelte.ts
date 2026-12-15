/** Dispatched on window when a control that calls the model becomes busy. */
export const MODEL_CALL = 'openquire:model-call';
/** Dispatched on window when that control is no longer busy. */
export const MODEL_CALL_END = 'openquire:model-call-end';
/** The description every control that calls the model carries. */
export const MODEL_CALL_TEXT = 'Calls the model: uses your credits and takes a moment.';

/**
 * The model controls at work in this tab, as the window events tell them: how many are busy now, and when the last one
 * was pressed (ms since the epoch; 0: none yet).
 */
export const modelCalls = $state({ busy: 0, startedAt: 0 });

if (typeof window !== 'undefined') {
  window.addEventListener(MODEL_CALL, () => {
    modelCalls.busy++;
    modelCalls.startedAt = Date.now();
  });
  window.addEventListener(MODEL_CALL_END, () => {
    modelCalls.busy = Math.max(0, modelCalls.busy - 1);
  });
}

/**
 * Announces that a model control became busy (true) or stopped (false), as a window event.
 * @param busy whether it is busy now
 */
export function announceModelCall(busy: boolean): void {
  window.dispatchEvent(new Event(busy ? MODEL_CALL : MODEL_CALL_END));
}

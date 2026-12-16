// Svelte's own flushSync, from its client runtime: the 'svelte' entry resolves to the server build under bun test, whose
// flushSync does nothing, and a *.svelte.ts module may not import the runtime itself (the compiler forbids it).
export { flush as flushSync } from 'svelte/internal/client';

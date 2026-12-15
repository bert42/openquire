/** The cast line of a story card. Pure, no dependencies. */

/**
 * How a story card names its cast: "with A", "with A, B", "with A, B, C +2", or "no cast yet".
 * @param names the cast's names in cast order
 */
export function castLine(names: readonly string[]): string {
  if (names.length === 0) return 'no cast yet';
  const shown = names.slice(0, 3).join(', ');
  return names.length > 3 ? `with ${shown} +${names.length - 3}` : `with ${shown}`;
}

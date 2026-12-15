import type { CastMember } from './repo';

/** What a request needs from the cast: its members in order and the point-of-view member's name, if any. */
export type CastInput = { members: Pick<CastMember, 'name' | 'tags' | 'personality' | 'looks' | 'voice' | 'layer'>[]; povName: string | null };

/**
 * The "## Cast" part of a system message: one heading per member, then each present line (traits, personality, looks,
 * voice, the story's layer). Empty when there are no members.
 * @param c the cast
 */
export function castBlock(c: CastInput): string {
  if (c.members.length === 0) return '';
  const members = c.members.map((m) => {
    const lines = [`### ${m.name}`];
    if (m.tags.length > 0) lines.push(`Traits: ${m.tags.join(', ')}`);
    const personality = m.personality.trim();
    if (personality) lines.push(personality);
    const looks = m.looks.trim();
    if (looks) lines.push(`Looks: ${looks}`);
    const voice = m.voice.trim();
    if (voice) lines.push(`Voice: ${voice}`);
    const layer = m.layer.trim();
    if (layer) lines.push(`In this story: ${layer}`);
    return lines.join('\n');
  });
  return ['## Cast', ...members].join('\n\n');
}

/**
 * Fills placeholders in the members' text (tags, personality, looks, voice, layer) but never in their names.
 * @param c the cast
 * @param fill the one-pass placeholder filler
 */
export function fillCastText(c: CastInput, fill: (text: string) => string): CastInput {
  return {
    ...c,
    members: c.members.map((m) => ({
      ...m,
      tags: m.tags.map(fill),
      personality: fill(m.personality),
      looks: fill(m.looks),
      voice: fill(m.voice),
      layer: fill(m.layer),
    })),
  };
}

/**
 * The "## Point of view" part; '' for the narrator.
 * @param c the cast
 */
export function povBlock(c: CastInput): string {
  if (!c.povName) return '';
  return `## Point of view\nWrite from ${c.povName}'s point of view: only what ${c.povName} perceives, thinks and knows.`;
}

/**
 * What {{char}} stands for: the point-of-view member, else the first member, else "the protagonist".
 * @param c the cast
 */
export function charName(c: CastInput): string {
  return c.povName ?? c.members[0]?.name ?? 'the protagonist';
}

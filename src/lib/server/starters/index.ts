import data from './characters.json';

/** One ready-made character shipped with OpenQuire. Every one is an adult; the sheet says so. */
export type Starter = {
  /** File-safe id; also the name of its picture in ./pictures. */
  slug: string;
  band: string;
  /** 'mature' ones are left out where only general ones are offered (OPENQUIRE_STARTERS=general). */
  rating: 'general' | 'mature';
  name: string;
  /** One line for the card. */
  line: string;
  tags: string[];
  personality: string;
  looks: string;
  voice: string;
  /** A few lines of the character in a story, shown in the starter's detail window; never copied into the library. */
  sample: string;
};

/** Every starter, in shipping order. */
export const STARTERS: readonly Starter[] = data as Starter[];

/**
 * The starters offered here: all of them, or only the general ones when OPENQUIRE_STARTERS is "general" (the hosted
 * trial's setting).
 * @param env environment variables
 */
export function offeredStarters(env: Record<string, string | undefined>): Starter[] {
  const generalOnly = (env.OPENQUIRE_STARTERS ?? '').trim().toLowerCase() === 'general';
  return STARTERS.filter((s) => !generalOnly || s.rating === 'general');
}

/**
 * One offered starter by its slug, or null (unknown, or not offered here).
 * @param env environment variables
 * @param slug the starter's slug
 */
export function offeredStarter(env: Record<string, string | undefined>, slug: string): Starter | null {
  return offeredStarters(env).find((s) => s.slug === slug) ?? null;
}

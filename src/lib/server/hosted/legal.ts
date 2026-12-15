import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config';
import { escapeHtml, renderMarkdown } from '../markdown';

/** The project's public repository, linked from the landing page and the footer. */
export const REPOSITORY_URL = 'https://github.com/bert42/openquire';

/** The two legal texts. */
export type LegalText = 'terms' | 'privacy';

/** Reads a legal text's Markdown source (with its {{placeholders}}). */
export type LegalReader = (which: LegalText) => string;

/**
 * The legal texts' Markdown. A build bundles them (Vite's glob import, so nothing is read from disk at run time);
 * where that call does not exist (the test runner) they are read from the source tree.
 * @param which the text
 */
function bundledText(which: LegalText): string {
  try {
    const raw = import.meta.glob('/src/lib/legal/*.md', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
    const text = raw[`/src/lib/legal/${which}.md`];
    if (text === undefined) throw new Error(`The ${which} text is missing`);
    return text;
  } catch (e) {
    if (!(e instanceof TypeError)) throw e;
    return readFileSync(join(import.meta.dirname, '../../legal', `${which}.md`), 'utf8');
  }
}

/**
 * Renders a legal text and puts the values in for its placeholders. The text is rendered first and the values are
 * put in afterwards as escaped plain text, so a value never becomes Markdown or HTML (an operator called
 * "<script>" or "*x*" is shown as typed) and a value that itself contains braces is left alone.
 * @param source the Markdown with {{name}} placeholders
 * @param values the value of each placeholder
 * @returns the HTML
 * @throws Error naming the placeholder when the text has one that has no value
 */
export function fillLegal(source: string, values: Record<string, string>): string {
  const html = renderMarkdown(source);
  for (const m of html.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)) {
    if (!Object.hasOwn(values, m[1]!)) throw new Error(`The legal text has a placeholder with no value: {{${m[1]}}}`);
  }
  return html.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_all, name: string) => escapeHtml(values[name]!));
}

/**
 * Renders both legal texts once, so a missing text or a placeholder with no value stops the start instead of failing the
 * first visitor.
 * @param config the hosted config
 * @param read where the Markdown comes from (the bundled texts unless a test gives its own)
 * @throws Error when a text is missing or has a placeholder with no value
 */
export function checkLegal(config: Config, read: LegalReader = bundledText): void {
  legalHtml('terms', config, read);
  legalHtml('privacy', config, read);
}

/**
 * The HTML of a legal text with its placeholders filled from the hosted config: {{origin}}, {{operator}}, {{country}}
 * and {{contact}}.
 * @param which the Terms or the Privacy notice
 * @param config the hosted config
 * @param read where the Markdown comes from (the bundled texts unless a test gives its own)
 * @throws Error when the config is not hosted or the text has a placeholder with no value
 */
export function legalHtml(which: LegalText, config: Config, read: LegalReader = bundledText): string {
  const h = config.hosted;
  if (!h) throw new Error('The legal texts need the hosted config');
  return fillLegal(read(which), { origin: h.origin, operator: h.operator.name, country: h.operator.country, contact: h.contact });
}

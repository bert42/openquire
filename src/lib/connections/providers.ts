/** The four choices a new connection starts from. */
export type ProviderId = 'openrouter' | 'openai' | 'local' | 'other';

/** The two local servers the Local server choice offers. */
export type LocalId = 'ollama' | 'lmstudio';

/** One provider choice: its label, address and the one help line shown under the buttons. */
export type Provider = {
  id: ProviderId;
  label: string;
  baseUrl: string;
  /** The help sentence's text before the link (if any), with its final period added by the component. */
  help: string;
  link?: { href: string; label: string };
  servers?: { id: LocalId; label: string; baseUrl: string }[];
};

/** The provider choices, in the order the card shows them. */
export const PROVIDERS: Provider[] = [
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    help: 'Create a key at',
    link: { href: 'https://openrouter.ai/keys', label: 'openrouter.ai/keys' },
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    help: 'Create a key at',
    link: { href: 'https://platform.openai.com/api-keys', label: 'platform.openai.com/api-keys' },
  },
  {
    id: 'local',
    label: 'Local server',
    baseUrl: 'http://localhost:11434/v1',
    help: 'No key needed. The server must be running.',
    servers: [
      { id: 'ollama', label: 'Ollama', baseUrl: 'http://localhost:11434/v1' },
      { id: 'lmstudio', label: 'LM Studio', baseUrl: 'http://localhost:1234/v1' },
    ],
  },
  {
    id: 'other',
    label: 'Other',
    baseUrl: '',
    help: 'Any OpenAI-compatible address, usually ending in /v1.',
  },
];

/** The Other choice's help line in hosted mode, where only a public https address is allowed. */
const HOSTED_OTHER_HELP = 'Any OpenAI-compatible https address, usually ending in /v1.';

/**
 * The provider choices a mode offers: all of them locally; in hosted mode no Local server, and Other asks for an https
 * address.
 * @param hosted whether the app runs in hosted mode
 */
export function providersFor(hosted: boolean): Provider[] {
  if (!hosted) return PROVIDERS;
  return PROVIDERS.filter((p) => p.id !== 'local').map((p) => (p.id === 'other' ? { ...p, help: HOSTED_OTHER_HELP } : p));
}

/**
 * The default name for a provider: its label, or the label with " 2", " 3"… when a connection already has that name.
 * @param label the provider's (or local server's) label
 * @param taken the names already in use, in any case
 */
export function defaultName(label: string, taken: string[]): string {
  const used = new Set(taken.map((n) => n.trim().toLowerCase()));
  if (!used.has(label.toLowerCase())) return label;
  let n = 2;
  while (used.has(`${label} ${n}`.toLowerCase())) n++;
  return `${label} ${n}`;
}

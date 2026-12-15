/**
 * The operator's tool for a hosted OpenQuire: `bun run admin <command>`, run on the server with the server's environment.
 * It only reads the arguments and prints; the work is in src/lib/server/hosted/admin.ts.
 */
import { loadConfig, type Config } from '../src/lib/server/config';
import {
  adminState,
  type Hosted,
  NO_REASON_TEXT,
  NoAccount,
  peek,
  readNewKeyFile,
  removeAccount,
  rotateMasterKey,
  setSuspended,
  stats,
  stuck,
  user,
  users,
  type UserLine,
} from '../src/lib/server/hosted/admin';

const USAGE = `Usage: bun run admin <command>

  stats
  users [--since YYYY-MM-DD] [--stuck | --broken | --top size|characters|requests|runs]
  user <email>
  peek <email> [--story <n>] [--out <file>] --reason "<text>"
  suspend <email> --reason "<text>"
  unsuspend <email> --reason "<text>"
  delete <email> --reason "<text>" --yes
  rotate-master-key --new-key-file <path> --server-stopped`;
const LOCAL_TEXT = "The admin tool is for hosted mode: run it with the server's environment (OPENQUIRE_MODE=hosted and the rest).";
/** The flags that take a value; every other known flag is a switch. */
const VALUE_FLAGS = new Set(['--since', '--top', '--story', '--out', '--reason', '--new-key-file']);
const SWITCHES = new Set(['--stuck', '--broken', '--yes', '--server-stopped']);
const TOPS = ['size', 'characters', 'requests', 'runs'] as const;

/** A stop with an exit code and what to say. */
class Stop extends Error {
  /**
   * @param code the exit code
   * @param message what to print (on stderr)
   */
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** Stops with the usage (exit 2). */
function usage(): never {
  throw new Stop(2, USAGE);
}

/**
 * Splits the arguments into words and flags.
 * @param argv the arguments after the command
 * @returns the positional words and the flags (a switch maps to true)
 */
function parse(argv: string[]): { words: string[]; flags: Map<string, string | true> } {
  const words: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (VALUE_FLAGS.has(a)) {
      const v = argv[++i];
      if (v === undefined) usage();
      flags.set(a, v);
    } else if (SWITCHES.has(a)) flags.set(a, true);
    else if (a.startsWith('--')) usage();
    else words.push(a);
  }
  return { words, flags };
}

/**
 * A UTC time as YYYY-MM-DD HH:MM.
 * @param iso an ISO time, or null
 */
function time(iso: string | null): string {
  return iso ? iso.slice(0, 16).replace('T', ' ') : '-';
}

/**
 * Bytes as MB with one decimal.
 * @param bytes the size
 */
function mb(bytes: number): string {
  return (bytes / 1_048_576).toFixed(1);
}

/**
 * A cell as printable text: every control character (C0, DEL and C1, so also ESC and line breaks) removed, since
 * addresses, titles, names and event details come from users or the network and must not move the cursor, colour the
 * terminal or break a row.
 * @param value the cell
 */
function clean(value: string | number): string {
  return String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
}

/**
 * An aligned table: a header row and the rows, columns padded to their widest cell; numbers (and sizes) right-aligned.
 * Every cell is cleaned (see clean).
 * @param head the column names
 * @param rows the cells
 */
function table(head: string[], rows: (string | number)[][]): string {
  const cells = [head, ...rows.map((r) => r.map(clean))];
  const widths = head.map((_, i) => Math.max(...cells.map((r) => r[i]!.length)));
  const right = head.map((_, i) => rows.length > 0 && rows.every((r) => typeof r[i] === 'number' || /^\d+\.\d$/.test(String(r[i]))));
  return cells.map((r) => r.map((c, i) => (right[i] ? c.padStart(widths[i]!) : c.padEnd(widths[i]!))).join('  ').trimEnd()).join('\n');
}

/**
 * A short list of labelled lines, labels padded to the widest; every value is cleaned (see clean).
 * @param rows the label and value of each line
 */
function pairs(rows: [string, string | number][]): string {
  const width = Math.max(...rows.map(([k]) => k.length));
  return rows.map(([k, v]) => `${k.padEnd(width)}  ${clean(v)}`.trimEnd()).join('\n');
}

/**
 * The table of account lines.
 * @param lines the accounts
 */
function userTable(lines: UserLine[]): string {
  if (lines.length === 0) return 'No accounts.';
  return table(
    ['EMAIL', 'STATUS', 'CREATED', 'LAST SEEN', 'STORIES', 'CHARACTERS', 'MB', 'REQUESTS TODAY', 'RUNS TODAY', 'ID'],
    lines.map((l) => [l.email, l.status, time(l.createdAt), time(l.lastSeenAt), l.stories, l.characters, mb(l.bytes), l.requestsToday, l.runsToday, l.id]),
  );
}

/**
 * The reason flag, required and not blank.
 * @param flags the parsed flags
 */
function reasonOf(flags: Map<string, string | true>): string {
  const r = flags.get('--reason');
  if (typeof r !== 'string' || !r.trim()) throw new Stop(2, NO_REASON_TEXT);
  return r;
}

/**
 * The one address a command takes.
 * @param words the positional words after the command
 */
function emailOf(words: string[]): string {
  if (words.length !== 1) usage();
  return words[0]!;
}

/** A command with its arguments checked, before anything is opened. */
type Plan =
  | { command: 'stats' }
  | { command: 'users'; since?: Date; stuck: boolean; broken: boolean; top?: (typeof TOPS)[number] }
  | { command: 'user'; email: string }
  | { command: 'peek'; email: string; story?: number; out?: string; reason: string }
  | { command: 'suspend' | 'unsuspend'; email: string; reason: string }
  | { command: 'delete'; email: string; reason: string }
  | { command: 'rotate-master-key'; keyFile: string };

/**
 * Checks a command and its arguments; opens and changes nothing.
 * @param command the command
 * @param words its positional words
 * @param flags its flags
 * @throws Stop (exit 2) for an unknown command, a wrong or missing argument, a missing reason, delete without --yes or
 *   rotate-master-key without --server-stopped
 */
function plan(command: string, words: string[], flags: Map<string, string | true>): Plan {
  switch (command) {
    case 'stats':
      if (words.length) usage();
      return { command };
    case 'users': {
      if (words.length) usage();
      if (['--stuck', '--broken', '--top'].filter((f) => flags.has(f)).length > 1) usage();
      let since: Date | undefined;
      const rawSince = flags.get('--since');
      if (rawSince !== undefined) {
        if (typeof rawSince !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(rawSince) || Number.isNaN(Date.parse(`${rawSince}T00:00:00Z`))) usage();
        since = new Date(`${rawSince}T00:00:00Z`);
      }
      const top = flags.get('--top');
      if (top !== undefined && !TOPS.includes(top as (typeof TOPS)[number])) usage();
      return { command, since, stuck: flags.has('--stuck'), broken: flags.has('--broken'), top: top as (typeof TOPS)[number] | undefined };
    }
    case 'user':
      return { command, email: emailOf(words) };
    case 'peek': {
      const email = emailOf(words);
      const rawStory = flags.get('--story');
      if (rawStory !== undefined && (typeof rawStory !== 'string' || !/^\d+$/.test(rawStory))) usage();
      const out = flags.get('--out');
      return { command, email, story: rawStory === undefined ? undefined : Number(rawStory), out: typeof out === 'string' ? out : undefined, reason: reasonOf(flags) };
    }
    case 'suspend':
    case 'unsuspend':
      return { command, email: emailOf(words), reason: reasonOf(flags) };
    case 'delete': {
      const email = emailOf(words);
      const reason = reasonOf(flags);
      if (!flags.has('--yes')) throw new Stop(2, 'Nothing was deleted: add --yes to delete this account and everything in it.');
      return { command, email, reason };
    }
    case 'rotate-master-key': {
      if (words.length) usage();
      const keyFile = flags.get('--new-key-file');
      if (typeof keyFile !== 'string') usage();
      if (!flags.has('--server-stopped')) throw new Stop(2, 'Nothing was changed: stop the server first, then run this again with --server-stopped.');
      return { command, keyFile };
    }
    default:
      return usage();
  }
}

/**
 * Runs a checked command and returns what to print and the exit code.
 * @param h the hosted state
 * @param p the command
 */
function run(h: Hosted, p: Plan): { out: string; code: number } {
  switch (p.command) {
    case 'stats': {
      const s = stats(h);
      const rows: [string, string][] = [
        ['accounts', `${s.accounts} (${s.confirmed} confirmed, ${s.suspended} suspended)`],
        ['active', `${s.active.day} in a day, ${s.active.week} in a week, ${s.active.month} in a month`],
        ['trial today', `${s.trialToday.calls} calls, ${s.trialToday.tokens} tokens`],
        ['disk', `${mb(s.diskBytes)} MB`],
      ];
      if (s.orphans > 0) rows.push(['orphan directories', `${s.orphans} (no account; remove by hand after checking)`]);
      return { code: 0, out: pairs(rows) };
    }
    case 'users': {
      if (p.stuck) {
        const rows = stuck(h).filter((r) => !p.since || r.lastSentAt >= p.since.toISOString());
        return { code: 0, out: rows.length ? table(['EMAIL', 'LINKS', 'LAST SENT'], rows.map((r) => [r.email, r.links, time(r.lastSentAt)])) : 'No stuck addresses.' };
      }
      return { code: 0, out: userTable(users(h, { since: p.since, top: p.top, broken: p.broken })) };
    }
    case 'user': {
      const u = user(h, p.email);
      if (!u) throw new NoAccount();
      const l = u.line;
      const out = [
        pairs([
          ['email', l.email],
          ['id', l.id],
          ['status', l.status],
          ['created', time(l.createdAt)],
          ['last seen', time(l.lastSeenAt)],
          ['stories', l.stories],
          ['characters', l.characters],
          ['size', `${mb(l.bytes)} MB`],
          ['today', `${l.requestsToday} requests, ${l.runsToday} runs`],
        ]),
        '',
        u.events.length ? table(['AT', 'KIND', 'DETAIL', 'ADDRESS'], u.events.map((e) => [time(e.at), e.kind, e.detail ?? '', e.address ?? ''])) : 'No events.',
      ];
      return { code: 0, out: out.join('\n') };
    }
    case 'peek': {
      const r = peek(h, p.email, { story: p.story, out: p.out, reason: p.reason });
      const tail: [string, string][] = [['characters', r.characters.length ? r.characters.join(', ') : 'none']];
      if (r.wrote) tail.push(['wrote', r.wrote]);
      const list = r.stories.length ? table(['N', 'TITLE', 'CHAPTERS', 'WORDS'], r.stories.map((x) => [x.n, x.title || '(untitled)', x.chapters, x.words])) : 'No stories.';
      return { code: 0, out: [list, '', pairs(tail)].join('\n') };
    }
    case 'suspend':
    case 'unsuspend':
      setSuspended(h, p.email, p.command === 'suspend', p.reason);
      return { code: 0, out: p.command === 'suspend' ? 'Suspended. The account can still sign in and download its data.' : 'No longer suspended.' };
    case 'delete':
      removeAccount(h, p.email, p.reason);
      return { code: 0, out: 'Deleted the account and everything in it.' };
    case 'rotate-master-key': {
      const r = rotateMasterKey(h, readNewKeyFile(p.keyFile));
      const lines = [`users ${r.users}, rewritten ${r.rewritten}, already new ${r.alreadyNew}, unreadable ${r.unreadable.length}, failed ${r.failed.length}`];
      if (r.unreadable.length) lines.push('', 'Unreadable with either key (left as they are):', table(['USER', 'CONNECTION'], r.unreadable.map((u) => [u.userId, u.connectionId])));
      if (r.failed.length) lines.push('', 'Could not be rotated (run again once fixed):', table(['USER', 'ERROR'], r.failed.map((f) => [f.userId, f.error])));
      lines.push('', 'Now start the server with the new key.');
      return { code: r.unreadable.length || r.failed.length ? 1 : 0, out: lines.join('\n') };
    }
  }
}

/**
 * The tool's entry: checks the command and its arguments, loads the server's config, opens the existing accounts
 * database, runs the command, prints and exits (0 done, 1 a failure such as an unknown address, 2 a usage mistake).
 * Nothing is opened or created before the arguments are checked.
 * @param argv the arguments after the script
 */
function main(argv: string[]): number {
  try {
    const [command, ...rest] = argv;
    if (!command) usage();
    const { words, flags } = parse(rest);
    const p = plan(command, words, flags);
    let config: Config;
    try {
      config = loadConfig(process.env);
    } catch (e) {
      throw new Stop(1, (e as Error).message);
    }
    if (config.mode !== 'hosted') throw new Stop(1, LOCAL_TEXT);
    const h = adminState(config);
    try {
      const { out, code } = run(h, p);
      console.log(out);
      return code;
    } finally {
      h.accounts.close();
    }
  } catch (e) {
    if (e instanceof Stop) {
      console.error(e.message);
      return e.code;
    }
    console.error(e instanceof NoAccount ? e.message : ((e as Error).message ?? String(e)));
    return 1;
  }
}

process.exit(main(process.argv.slice(2)));

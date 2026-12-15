const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/**
 * Parses a stored timestamp (SQLite "YYYY-MM-DD HH:MM:SS" in UTC, or ISO) into a Date; null when unreadable.
 * @param ts the stored text
 */
export function parseStored(ts: string): Date | null {
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(ts) ? ts : `${ts.replace(' ', 'T')}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Formats a date as "3 Dec", with the year when it is not this year.
 * @param d the date
 * @param now the reference time (default: now)
 */
export function shortDate(d: Date, now: Date = new Date()): string {
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const date = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? date : `${date} ${d.getFullYear()}`;
}

/**
 * Describes when a connection was last checked: "just now", "N minutes ago", "N hours ago", "yesterday", then a date
 * ("9 Dec", with the year when it is not this year). Null ("never") comes back as ''.
 * @param ts the stored timestamp, or null
 * @param now the reference time (default: now)
 */
export function checkedAgo(ts: string | null, now: Date = new Date()): string {
  if (!ts) return '';
  const d = parseStored(ts);
  if (!d) return ts;
  const ago = now.getTime() - d.getTime();
  if (ago < MIN) return 'just now';
  if (ago < HOUR) {
    const n = Math.floor(ago / MIN);
    return `${n} minute${n === 1 ? '' : 's'} ago`;
  }
  if (ago < DAY) {
    const n = Math.floor(ago / HOUR);
    return `${n} hour${n === 1 ? '' : 's'} ago`;
  }
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  if (start(d) === start(now) - DAY) return 'yesterday';
  return shortDate(d, now);
}

/**
 * Describes how long ago a stored timestamp was: "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", then
 * the date. Unreadable timestamps come back unchanged.
 * @param ts the stored timestamp
 * @param now the reference time (default: now)
 */
export function relativeTime(ts: string, now: Date = new Date()): string {
  const d = parseStored(ts);
  if (!d) return ts;
  const ago = now.getTime() - d.getTime();
  if (ago < MIN) return 'just now';
  if (ago < HOUR) return `${Math.floor(ago / MIN)} min ago`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)} h ago`;
  if (ago < 2 * DAY) return 'yesterday';
  if (ago < 14 * DAY) return `${Math.floor(ago / DAY)} days ago`;
  return d.toISOString().slice(0, 10);
}


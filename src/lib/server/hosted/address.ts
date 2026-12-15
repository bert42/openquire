/**
 * The visitor's address from X-Forwarded-For, counted from the right: each trusted proxy appends the address it was
 * reached from, so the entry `hops` places from the right is the visitor (default 2: the last entry is the Cloudflare
 * edge added by Traefik, the one before it the visitor added by Cloudflare). Entries further left are whatever the
 * visitor sent and are ignored.
 * @param xff the X-Forwarded-For header, or null when absent
 * @param socket the address the request came from (the nearest proxy)
 * @param hops how many trusted proxies append to the header (0: use the socket address)
 * @returns the visitor's address; the socket address when the header has fewer entries than hops or is missing
 */
export function clientAddress(xff: string | null, socket: string, hops: number): string {
  if (!xff || hops <= 0) return socket;
  const entries = xff.split(',').map((e) => e.trim()).filter((e) => e !== '');
  if (entries.length < hops) return socket;
  return entries[entries.length - hops] as string;
}

/**
 * The group an address is limited by: an IPv4 /24 ("203.0.113.0/24") or an IPv6 /64 ("2001:db8:1:2::/64", written
 * the same way however the address was). An IPv4-mapped IPv6 address counts as its IPv4 address.
 * @param address an IPv4 or IPv6 address
 * @returns the group; anything that is not an address is its own group
 */
export function addressGroup(address: string): string {
  const a = address.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const v4 = ipv4(a.startsWith('::ffff:') ? a.slice(7) : a);
  if (v4) return `${v4[0]}.${v4[1]}.${v4[2]}.0/24`;
  const v6 = ipv6(a);
  if (v6) return `${v6.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64`;
  return address;
}

/**
 * The wider group refused sign-ups are throttled by: an IPv4 /24 (as addressGroup) or an IPv6 /48 ("2001:db8:1::/48"),
 * since one IPv6 user commonly holds a whole /48 and could step through its /64s.
 * @param address an IPv4 or IPv6 address
 * @returns the group; anything that is not an address is its own group
 */
export function refusalGroup(address: string): string {
  const a = address.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (ipv4(a.startsWith('::ffff:') ? a.slice(7) : a)) return addressGroup(address);
  const v6 = ipv6(a);
  if (v6) return `${v6.slice(0, 3).map((g) => g.toString(16)).join(':')}::/48`;
  return address;
}

/**
 * Parses a dotted IPv4 address.
 * @param s the text
 * @returns its four numbers, or null
 */
function ipv4(s: string): number[] | null {
  const parts = s.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) return null;
  return parts.map(Number);
}

/**
 * Parses an IPv6 address (with "::" and an optional dotted IPv4 tail).
 * @param s the text, lower case
 * @returns its eight 16-bit groups, or null
 */
function ipv6(s: string): number[] | null {
  if (!s.includes(':')) return null;
  let text = s;
  const lastColon = text.lastIndexOf(':');
  const v4 = ipv4(text.slice(lastColon + 1));
  if (v4) text = text.slice(0, lastColon + 1) + [(v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!].map((n) => n.toString(16)).join(':');
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

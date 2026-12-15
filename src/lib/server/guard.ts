/**
 * Refuses requests a foreign web page could make on the user's behalf.
 * DNS rebinding: the Host must be 127.0.0.1:<port> or localhost:<port>.
 * CSRF: anything but GET/HEAD must come from OpenQuire's own pages (Sec-Fetch-Site same-origin or none; without that
 * header, an Origin equal to the request's own origin). sendBeacon posts pass, as they are same-origin.
 * @param req method and the Host, Sec-Fetch-Site and Origin header values (null when absent)
 * @param port the port OpenQuire listens on
 * @returns the refusal text, or null when the request may proceed
 */
export function checkLocalOnly(req: { method: string; host: string | null; secFetchSite: string | null; origin: string | null }, port: number): string | null {
  const host = (req.host ?? '').toLowerCase();
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return 'Forbidden: OpenQuire only answers on 127.0.0.1 or localhost.';
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const ok = req.secFetchSite !== null ? req.secFetchSite === 'same-origin' || req.secFetchSite === 'none' : req.origin !== null && req.origin.toLowerCase() === `http://${host}`;
    if (!ok) return 'Forbidden: cross-site request refused.';
  }
  return null;
}

/**
 * The hosted guard, in place of the local-only one. DNS rebinding and stray hosts: the Host must be the configured
 * origin's host. CSRF, by the local rule: anything but GET/HEAD must come from OpenQuire's own pages (Sec-Fetch-Site
 * same-origin or none; without that header, an Origin equal to the configured origin).
 * @param req method and the Host, Sec-Fetch-Site and Origin header values (null when absent)
 * @param origin the configured public origin (OPENQUIRE_ORIGIN), such as https://openquire.ai
 * @returns the refusal text, or null when the request may proceed
 */
export function checkHosted(req: { method: string; host: string | null; secFetchSite: string | null; origin: string | null }, origin: string): string | null {
  const own = new URL(origin);
  const host = (req.host ?? '').toLowerCase();
  if (host !== own.host.toLowerCase()) return `Forbidden: OpenQuire answers only on ${own.host}.`;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const ok = req.secFetchSite !== null ? req.secFetchSite === 'same-origin' || req.secFetchSite === 'none' : req.origin !== null && req.origin.toLowerCase() === own.origin.toLowerCase();
    if (!ok) return 'Forbidden: cross-site request refused.';
  }
  return null;
}

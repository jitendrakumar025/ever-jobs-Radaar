/**
 * Spec 5036: which proxies a site's scraper gets.
 *
 * - A caller's own `proxies` always win.
 * - Otherwise the `DEFAULT_PROXIES` pool applies, to every site when
 *   `DEFAULT_PROXY_SITES` is empty (the behaviour before this spec), or only
 *   to the sites it names.
 *
 * Naming sites matters with a paid, metered proxy: only a few boards block
 * datacenter IPs (in production, 2026-11-10: Naukri 403/406, LinkedIn 429,
 * Internshala detail pages 403, Glassdoor 403), while ATS APIs and most
 * boards answer directly. Sending those through the proxy would only add
 * cost and latency.
 */
export function resolveProxies(
  site: string,
  requested: string[] | undefined,
  defaults: string[],
  proxySites: string[],
): string[] | undefined {
  if (requested?.length) return requested;
  if (!defaults.length) return undefined;
  if (proxySites.length && !proxySites.some((s) => s.toLowerCase() === site.toLowerCase())) return undefined;
  return defaults;
}

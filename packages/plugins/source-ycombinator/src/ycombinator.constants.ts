/**
 * Y Combinator "Work at a Startup" general job search (Site.YCOMBINATOR).
 *
 * Distinct from the source-ats-workatastartup plugin: that one harvests a
 * single already-known company's board given a `companySlug`. This plugin
 * has no company known in advance — it searches/browses across the whole
 * YC portfolio, confirmed live against the real endpoints:
 *   - keyword list: GET /jobs/search?q={term} (plain JSON, up to 30 results,
 *     no pagination — a `page` param has zero effect, confirmed live)
 *   - default list (no searchTerm): GET /jobs (Inertia.js `data-page` SSR
 *     blob, ~27 curated jobs)
 *   - per-job detail: GET /jobs/{numeric id} (same Inertia pattern,
 *     component `jobs/public/pages/JobDetailPage`) — no schema.org ld+json
 *     on this route (unlike the YC-mirror company-page route the ATS
 *     plugin uses), so detail parsing reads Inertia props directly.
 * No Cloudflare/bot protection observed; plain HTTP with a normal UA +
 * Accept header gets a clean 200 every time.
 */
export const YC_BASE_URL = 'https://www.workatastartup.com';

export function ycSearchUrl(term: string): string {
  return `${YC_BASE_URL}/jobs/search?q=${encodeURIComponent(term)}`;
}

export function ycDefaultListUrl(): string {
  return `${YC_BASE_URL}/jobs`;
}

/**
 * Spec 5037: YC's own jobs board, which has location pages listing Work at a Startup jobs
 * (https://www.ycombinator.com/jobs/location/india) plus role pages it links to
 * (/jobs/role/software-engineer/india). Same job ids as Work at a Startup.
 */
export const YC_JOBS_SITE_URL = 'https://www.ycombinator.com';

export function ycLocationListUrl(locationSlug: string): string {
  return `${YC_JOBS_SITE_URL}/jobs/location/${encodeURIComponent(locationSlug)}`;
}

/** "India" → "india", "San Francisco" → "san-francisco"; null when empty. */
export function ycLocationSlug(location: string | null | undefined): string | null {
  const slug = (location ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || null;
}

/** Role pages read per location scrape, at most (the India page links 8). */
export const YC_MAX_ROLE_PAGES = 10;

export function ycJobDetailUrl(id: number | string): string {
  return `${YC_BASE_URL}/jobs/${id}`;
}

export function ycCompanyUrl(companySlug: string): string {
  return `${YC_BASE_URL}/companies/${encodeURIComponent(companySlug)}`;
}

export const YC_HEADERS: Record<string, string> = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
};

/** JSON responses from /jobs/search want an Accept: application/json header. */
export const YC_JSON_HEADERS: Record<string, string> = {
  ...YC_HEADERS,
  Accept: 'application/json',
};
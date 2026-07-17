// Research findings (confirmed live, see instahyre.service.ts):
// - The whole domain sits behind Cloudflare's managed JS challenge — a
//   plain HTTP client gets a 403 "Just a moment..." challenge page every
//   time, even with browser-like headers. wreq-js's chrome_120 TLS/JA3
//   impersonation (same technique as source-indeed's HTML fallback) gets a
//   clean 200 with no proxy needed.
// - Despite the AngularJS 1.2 SPA frontend, job data is NOT embedded in the
//   initial HTML (no SSR/hydration blob) — the list is fetched client-side
//   from a real, public, unauthenticated JSON REST endpoint:
//   GET /api/v1/job_search?source=opportunities&offset=<n>[&skills=<term>][&jobLocations=<loc>]
//   Fixed page size of 35 regardless of any `limit` param sent; paginate via
//   `offset` (0-based), using `meta.total_count` / `meta.next` to know when
//   to stop. `skills` and `jobLocations` are confirmed live to actually
//   filter results (not just accepted-and-ignored).
// - The list payload has no description/salary/employment-type — those
//   live on each job's public detail page (`public_url` from the list
//   item), which IS server-rendered and carries a schema.org `JobPosting`
//   JSON-LD block (same pattern as source-indeed's HTML fallback) with the
//   full HTML description, `employmentType`, `datePosted`, a structured
//   `jobLocation` address, and `hiringOrganization.sameAs`/`logo`.
// - India-only platform (matches the CLAUDE.md-documented drop of
//   single-country boards elsewhere in this repo) — no country/domain
//   variants to handle.
export const INSTAHYRE_BASE_URL = 'https://www.instahyre.com';
export const INSTAHYRE_LIST_PAGE_SIZE = 35;

export interface InstahyreListParams {
  offset: number;
  skills?: string;
  jobLocations?: string;
}

export function instahyreListUrl(params: InstahyreListParams): string {
  const url = new URL(`${INSTAHYRE_BASE_URL}/api/v1/job_search`);
  url.searchParams.set('source', 'opportunities');
  url.searchParams.set('offset', String(params.offset));
  if (params.skills) url.searchParams.set('skills', params.skills);
  if (params.jobLocations) url.searchParams.set('jobLocations', params.jobLocations);
  return url.toString();
}

export const INSTAHYRE_API_HEADERS: Record<string, string> = {
  accept: 'application/json, text/plain, */*',
  'accept-language': 'en-US,en;q=0.9',
  referer: `${INSTAHYRE_BASE_URL}/search-jobs`,
  'x-requested-with': 'XMLHttpRequest',
};

export const INSTAHYRE_HTML_HEADERS: Record<string, string> = {
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
};
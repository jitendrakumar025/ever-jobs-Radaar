/**
 * Constants for the Dover recruiting-automation ATS careers platform.
 *
 * Dover (dover.com) is a modern recruiting-automation ATS whose candidate-facing
 * product is a no-code, hosted/embeddable careers page. Every customer tenant
 * publishes a branded, public, unauthenticated job board on Dover's application
 * host (`app.dover.com`) under one of two addressing forms:
 *
 *   1. The short board slug form (the most common; used for embeds):
 *
 *        https://app.dover.com/jobs/{slug}
 *          e.g. https://app.dover.com/jobs/dover
 *               https://app.dover.com/jobs/beimpact
 *
 *   2. The company + careers-page UUID form:
 *
 *        https://app.dover.com/{company}/careers/{careersPageId}
 *          e.g. https://app.dover.com/dover/careers/733c3162-cbbd-6558-9866-1d6b8561f8b9
 *
 * Both views are client-rendered single-page apps, so the board HTML carries no
 * server-side job links. The stable public surface is the careers SPA's backing
 * JSON endpoint, served unauthenticated from Dover's API host so the hosted board
 * (and any embed) can render it client-side:
 *
 *   GET https://app.dover.com/api/v1/careers-page/{slug}
 *     → { jobs: [ { id, title, location, ... }, ... ] }  (the public board feed)
 *
 * The feed returns every open role for the tenant in one document (no server-side
 * pagination of the job set), so we slice client-side to honour `resultsWanted`.
 * As a defensive fallback — and because Dover pre-renders each board for
 * Google-for-Jobs — the adapter also scans the board HTML for any embedded
 * `application/ld+json` schema.org `JobPosting` blocks, so a markup/endpoint shift
 * still yields roles rather than an empty result.
 *
 * An unknown slug (HTTP 404 / 4xx), a missing feed, a malformed page, or a
 * non-JSON payload degrades to an empty (graceful) result rather than throwing, so
 * a single bad tenant never breaks a batch run.
 *
 * Surface confidence (researched 2026-06-03, no authentication):
 *  - Confirmed the platform + the two tenant board URL forms
 *    (`app.dover.com/jobs/{slug}` and `app.dover.com/{company}/careers/{uuid}`) and
 *    real, named tenants on it: `dover` (Dover), `beimpact`, `unthread` (Unthread),
 *    `backbone` (Backbone), `paces` (Paces), `daysheets` (Daysheets).
 *  - The boards are JS-rendered SPAs, so an unauthenticated no-JS fetch returns
 *    only the app shell; the careers feed JSON's exact byte-level shape could NOT
 *    be confirmed via a no-JS fetch. Dover documents a public "list all jobs"
 *    careers surface, so the parser is written defensively around it
 *    (verified=false).
 */

/** Dover application host that serves the hosted/embedded careers boards. */
export const DOVER_HOST = 'https://app.dover.com';

/** Root domain — used to recognise board hosts passed via `companyUrl`. */
export const DOVER_ROOT_DOMAIN = 'dover.com';

/**
 * Public, unauthenticated careers-page JSON feed that enumerates a tenant's open
 * roles. `{slug}` is the board slug (the `/jobs/{slug}` label, or the company
 * label of a `/{company}/careers/{uuid}` URL).
 */
export const DOVER_CAREERS_API_TEMPLATE = 'https://app.dover.com/api/v1/careers-page/{slug}';

/** Short board URL template (`/jobs/{slug}`) — used to fetch the board HTML fallback. */
export const DOVER_BOARD_URL_TEMPLATE = 'https://app.dover.com/jobs/{slug}';

/**
 * Default internal results cap. Mirrors the sibling ATS adapters: the public DTO
 * default is small, but when a caller omits `resultsWanted` entirely we ingest up
 * to 100 of the tenant's open roles.
 */
export const DOVER_DEFAULT_RESULTS = 100;

/*
 * Spec 5031: the live careers-page protocol (observed on jobs.dover.com
 * 2026-11-07; app.dover.com serves the same API). The old
 * `/api/v1/careers-page/{slug}` feed above returns 404 for every tenant.
 *   1. GET /api/v1/careers-page-slug/{slug}          → { id (client id), name, slug, logo } | 404
 *   2. GET /api/v1/job-groups/{clientId}/job-groups  → [{ name, jobs[{ id, title, locations, workplace_type, is_published, is_sample }] }]
 *   3. GET /api/v1/inbound/application-portal-job/{jobId}
 *        → { title, user_provided_description (HTML), locations, compensation, client_name, client_domain, created, active } | 404
 *      (no trailing slash: with one, the SPA shell answers instead)
 */
export const DOVER_API_BASE = 'https://jobs.dover.com/api/v1';
export const doverCareersPageSlugUrl = (slug: string): string => `${DOVER_API_BASE}/careers-page-slug/${encodeURIComponent(slug)}`;
export const doverJobGroupsUrl = (clientId: string): string => `${DOVER_API_BASE}/job-groups/${encodeURIComponent(clientId)}/job-groups`;
export const doverPortalJobUrl = (jobId: string): string => `${DOVER_API_BASE}/inbound/application-portal-job/${encodeURIComponent(jobId)}`;
/** Public job page (`app.dover.com/apply/{slug}/{id}` redirects here). */
export const doverPublicJobUrl = (slug: string, jobId: string): string => `https://jobs.dover.com/${encodeURIComponent(slug)}/${encodeURIComponent(jobId)}`;
/**
 * Detail calls in flight per batch. Dover rate-limits bursts: about 11 rapid
 * requests, then HTTP 429 (seen 2026-11-07 on semianalysis, 51 jobs). Keep
 * batches small, pause between them, and retry 429 with exponential backoff
 * (DOVER_RETRY_OPTIONS).
 */
export const DOVER_DETAIL_CONCURRENCY = 2;
/** Pause between detail batches (ms, jittered up to 2x). */
export const DOVER_DETAIL_BATCH_PAUSE_MS = 500;
/** Shared HTTP client retry policy for Dover APIs (429/5xx). */
export const DOVER_RETRY_OPTIONS = { retries: 4, retryDelay: 2000, retryBackoff: 'exponential' as const, retryMaxDelay: 16000 };

/** Default request headers. The board host expects a browser-like UA. */
export const DOVER_HEADERS: Record<string, string> = {
  Accept: 'application/json,text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
};

/**
 * Matches a Dover board path, capturing the tenant slug. Both `/jobs/{slug}` and
 * `/{company}/careers/{uuid}` forms are recognised; the first path segment (or the
 * `/jobs/` label) is the tenant slug used to address the careers feed.
 */
export const DOVER_BOARD_PATH_REGEX = /^\/(?:jobs\/([^/?#]+)|([^/?#]+)\/careers(?:\/|$))/i;

/**
 * Extracts every `<script type="application/ld+json">…</script>` block's inner
 * JSON text from a board page. A page may carry several JSON-LD blocks
 * (Organization, BreadcrumbList, JobPosting); we scan them all for `JobPosting`
 * objects.
 */
export const DOVER_JSONLD_REGEX =
  /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

/** Detects remote / distributed roles across the title, location, and body text. */
export const DOVER_REMOTE_REGEX =
  /\b(remote|distributed|work\s*from\s*home|wfh|telecommute|fully\s*remote|anywhere)\b/i;

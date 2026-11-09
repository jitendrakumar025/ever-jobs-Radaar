/**
 * jobs.dover.com: Dover's public startup job board (Spec 5030).
 * Endpoints observed from the site's own network calls on 2026-11-07.
 */
export const DOVER_JOBS_BASE_URL = 'https://jobs.dover.com';

/** `?limit=≤100&offset=N&ordering=recent[&q=keyword]` → `{ count, next, results[] }`. */
export const DOVER_JOBS_LIST_URL = `${DOVER_JOBS_BASE_URL}/api/v1/job-board/jobs/`;

/** `{id}/` → list fields + `user_provided_description` (HTML); 404 when gone. */
export const doverJobsDetailUrl = (id: string): string => `${DOVER_JOBS_LIST_URL}${encodeURIComponent(id)}/`;

/** Public job page; `app.dover.com/apply/{slug}/{id}` redirects here. */
export const doverJobsPublicUrl = (clientSlug: string, id: string): string =>
  `${DOVER_JOBS_BASE_URL}/${encodeURIComponent(clientSlug)}/${encodeURIComponent(id)}`;

/** API maximum page size (a larger `limit` is clamped to 100). */
export const DOVER_JOBS_PAGE_SIZE = 100;

/** Hard stop on list pages (the whole board was 498 jobs on 2026-11-07). */
export const DOVER_JOBS_MAX_PAGES = 20;

/**
 * Detail requests in flight per batch. Dover's API answers HTTP 429 after
 * about 11 rapid requests (2026-11-07), so keep batches small, pause between
 * them, and retry 429 with exponential backoff.
 */
export const DOVER_JOBS_DETAIL_CONCURRENCY = 2;
/** Pause between detail batches (ms, jittered up to 2x). */
export const DOVER_JOBS_DETAIL_BATCH_PAUSE_MS = 500;
/** Shared HTTP client retry policy (429/5xx). */
export const DOVER_JOBS_RETRY_OPTIONS = { retries: 4, retryDelay: 2000, retryBackoff: 'exponential' as const, retryMaxDelay: 16000 };

export const DOVER_JOBS_DEFAULT_RESULTS = 25;

export const DOVER_JOBS_HEADERS: Record<string, string> = {
  Accept: 'application/json',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36',
};

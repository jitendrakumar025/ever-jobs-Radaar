// Ground-truthed live against the real site (confirmed via direct
// requests, not assumed): the whole domain sits behind a Cloudflare
// managed challenge — a plain HTTP client 403s ("Just a moment...") on
// every request, same as source-instahyre. The previous `/api/jobs` and
// `/feed.json` endpoints both 404 — they never existed; there is no JSON
// API. The real, public, linked-from-the-homepage feed is this RSS URL.
export const STARTUPJOBS_FEED_URL = 'https://startup.jobs/feeds/jobs';

/** Detail pages fetched in parallel per batch (kept low: Cloudflare challenges bursts). */
export const STARTUPJOBS_DETAIL_CONCURRENCY = 3;
/** Attempts per detail page before falling back to the feed snippet. */
export const STARTUPJOBS_DETAIL_ATTEMPTS = 2;

export const STARTUPJOBS_HEADERS: Record<string, string> = {
  accept: 'application/rss+xml, application/xml, text/xml, */*',
  'accept-language': 'en-US,en;q=0.9',
};

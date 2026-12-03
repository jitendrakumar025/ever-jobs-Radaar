/** Wellfound site root. */
export const WELLFOUND_BASE_URL = 'https://wellfound.com';

/**
 * Spec 5037: a location's public job page, e.g. https://wellfound.com/location/india?page=2.
 * 20 companies a page with up to 3 jobs each (about 50 jobs); India reported 5,284 jobs over
 * 100 pages on 2026-11-19.
 */
export function wellfoundLocationUrl(slug: string, page: number): string {
  const url = `${WELLFOUND_BASE_URL}/location/${encodeURIComponent(slug)}`;
  return page > 1 ? `${url}?page=${page}` : url;
}

/** "India" → "india", "New Delhi" → "new-delhi"; null when there is nothing to use. */
export function wellfoundLocationSlug(location: string | null | undefined): string | null {
  const slug = (location ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || null;
}

/** Jobs a page usually carries (20 companies × up to 3). Used to turn `resultsWanted` into pages. */
export const WELLFOUND_JOBS_PER_PAGE = 50;
/** Pages read in one scrape, whatever `resultsWanted` asks for. */
export const WELLFOUND_MAX_PAGES_PER_RUN = 10;
/** Page count assumed until a page reports the real one (the site caps listings at 100 pages). */
export const WELLFOUND_DEFAULT_PAGE_COUNT = 100;
/** One rotation step: the page window moves on once per cycle (Ritwiz scrapes every 2 h). */
export const WELLFOUND_CYCLE_MS = 2 * 60 * 60 * 1000;

/**
 * Listings live longer than this are skipped unless the search sets `hoursOld`. Deeper location
 * pages carry posts from 2022–2023 that are still listed (27% of one two-page sample on
 * 2026-11-19 were over 180 days old).
 */
export const WELLFOUND_MAX_AGE_DAYS = 180;

/** Pause between page requests (ms). */
export const WELLFOUND_DELAY_MIN = 3000;
export const WELLFOUND_DELAY_MAX = 7000;

export const WELLFOUND_HEADERS: Record<string, string> = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
};

export const HIMALAYAS_API_URL = 'https://himalayas.app/jobs/api';
export const HIMALAYAS_HEADERS: Record<string, string> = {
  Accept: 'application/json',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129 Safari/537.36',
};
export const HIMALAYAS_PAGE_SIZE = 20;

/** Search endpoint with `country` / `q` filters, page-numbered (Spec 5027). */
export const HIMALAYAS_SEARCH_URL = 'https://himalayas.app/jobs/api/search';

/** Hard stop for search paging (20/page) so a large resultsWanted cannot run away. */
export const HIMALAYAS_MAX_SEARCH_PAGES = 50;

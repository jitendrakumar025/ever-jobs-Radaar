/**
 * Taleo Enterprise public career-section protocol (Spec 5027, verified live
 * 2026-11-06 on hyatt.taleo.net/1 and schneider.taleo.net/1).
 *
 *   1. GET  https://{co}.taleo.net/careersection/{section}/jobsearch.ftl?lang=en
 *      → session cookies + the numeric `portal` id embedded in the page.
 *   2. POST https://{co}.taleo.net/careersection/rest/jobboard/searchjobs?lang=en&portal={portal}
 *      body = TALEO search body below, with the cookies from step 1
 *      → { requisitionList[{ contestNo, column[], locationsColumns[] }], pagingData.totalCount }
 *   3. GET  https://{co}.taleo.net/careersection/{section}/jobdetail.ftl?job={contestNo}&lang=en
 *      → the description, URL-encoded inside `<input id="initialHistory">`,
 *        "!|!"-separated, with HTML blocks prefixed "!*!".
 *
 * The plugin's old request (no `portal`, flat `{pageSize, keyword}` body)
 * gets HTTP 400 "An Error Occurred in TEE" on every tenant.
 * `column[]` is per-tenant configurable: [0] is always the title,
 * `locationsColumns` gives the index of a JSON-encoded location list such
 * as `["US-TX-Austin"]`, and one column usually holds a date like "Nov 6, 2026".
 */

export const TALEO_ENTERPRISE_PAGE_SIZE = 25;

export function buildTaleoSearchPageUrl(company: string, section: string): string {
  return `https://${company}.taleo.net/careersection/${encodeURIComponent(section)}/jobsearch.ftl?lang=en`;
}

export function buildTaleoRestUrl(company: string, portal: string): string {
  return `https://${company}.taleo.net/careersection/rest/jobboard/searchjobs?lang=en&portal=${encodeURIComponent(portal)}`;
}

export function buildTaleoDetailUrl(company: string, section: string, contestNo: string): string {
  return `https://${company}.taleo.net/careersection/${encodeURIComponent(section)}/jobdetail.ftl?job=${encodeURIComponent(contestNo)}&lang=en`;
}

/** The numeric portal id embedded in jobsearch.ftl (e.g. `portal: '460210089'`). */
export function extractTaleoPortalId(html: string): string | null {
  const m = html.match(/portal['"]?\s*[:=]\s*['"]?(\d{6,})/);
  return m ? m[1] : null;
}

/** `name=value` pairs from Set-Cookie headers, joined for a Cookie request header. */
export function cookieHeaderFrom(setCookie: string[] | string | undefined): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return list.map((c) => c.split(';')[0].trim()).filter(Boolean).join('; ');
}

export function buildTaleoSearchBody(pageNo: number, keyword = '', location = '') {
  return {
    multilineEnabled: false,
    sortingSelection: { sortBySelectionParam: '3', ascendingSortingOrder: 'false' },
    fieldData: { fields: { KEYWORD: keyword, LOCATION: location }, valid: true },
    filterSelectionParam: {
      searchFilterSelections: [
        { id: 'POSTING_DATE', selectedValues: [] },
        { id: 'LOCATION', selectedValues: [] },
        { id: 'JOB_FIELD', selectedValues: [] },
      ],
    },
    advancedSearchFiltersSelectionParam: { searchFilterSelections: [] },
    pageNo,
  };
}

export interface TaleoRequisition {
  contestNo?: string | null;
  jobId?: string | null;
  column?: Array<string | null> | null;
  locationsColumns?: number[] | null;
}

export interface TaleoMappedRequisition {
  contestNo: string;
  title: string;
  location: string | null;
  datePosted: string | null;
}

const DATE_COL = /^[A-Z][a-z]{2,8}\.? \d{1,2}, \d{4}$/;

/** "US-TX-Austin" → "Austin, TX, US"; other labels pass through. */
function humanLocation(raw: string): string {
  const parts = raw.split('-').map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2 && /^[A-Z]{2,3}$/.test(parts[0])) return parts.slice(1).reverse().concat(parts[0]).join(', ');
  return raw.trim();
}

export function mapTaleoRequisition(item: TaleoRequisition): TaleoMappedRequisition | null {
  const cols = item.column ?? [];
  const title = (cols[0] ?? '').trim();
  const contestNo = (item.contestNo ?? '').trim();
  if (!title || !contestNo) return null;

  let location: string | null = null;
  for (const idx of item.locationsColumns ?? []) {
    const raw = cols[idx];
    if (!raw) continue;
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length) { location = humanLocation(String(arr[0])); break; }
    } catch {
      location = humanLocation(raw);
      break;
    }
  }

  const dateCol = cols.find((c) => c && DATE_COL.test(c.trim()));
  const d = dateCol ? new Date(dateCol) : null;
  return { contestNo, title, location, datePosted: d && !isNaN(d.getTime()) ? d.toISOString().split('T')[0] : null };
}

/**
 * Description HTML from jobdetail.ftl's `initialHistory`. HTML blocks are
 * "!*!"-prefixed and appear twice (display + print), so they are de-duplicated
 * in order.
 */
export function parseTaleoDescription(detailHtml: string): string | null {
  const m = detailHtml.match(/id="initialHistory"[^>]*value="([^"]*)"/) ?? detailHtml.match(/value="([^"]*)"[^>]*id="initialHistory"/);
  if (!m) return null;
  let decoded: string;
  // Descriptions can contain a literal "%" ("100% paid training", Schneider),
  // which makes strict decodeURIComponent throw. Escape stray "%" first.
  const safe = m[1].replace(/\+/g, ' ').replace(/%(?![0-9A-Fa-f]{2})/g, '%25');
  try { decoded = decodeURIComponent(safe); } catch { return null; }
  const seen = new Set<string>();
  const blocks: string[] = [];
  for (const part of decoded.split('!|!')) {
    if (!part.startsWith('!*!')) continue;
    const html = part.slice(3).trim();
    if (html.length < 40 || seen.has(html)) continue;
    seen.add(html);
    blocks.push(html);
  }
  return blocks.length ? blocks.join('\n') : null;
}

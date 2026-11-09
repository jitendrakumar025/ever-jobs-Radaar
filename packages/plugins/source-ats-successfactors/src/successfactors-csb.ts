import * as cheerio from 'cheerio';

/**
 * SAP SuccessFactors **Career Site Builder** (CSB / RMK, "jobs2web") parsing,
 * Spec 5027.
 *
 * Most SuccessFactors customers publish jobs on a CSB site under their own
 * domain (`jobs.cargill.com`, `careers.aktglobal.com`, …), not on
 * `{company}.successfactors.com`. That host does not exist, which is why every
 * directory slug failed with DNS ENOTFOUND. The public OData API also requires
 * auth. CSB sites share one server-rendered template family (verified live
 * 2026-11-06 on jobs.cargill.com):
 *
 *   search   GET https://{host}/search/?q={kw}&locationsearch={loc}&startrow={n}
 *            25 results per page; "Showing 1 to 25 of 83 Jobs"
 *            tile template: `.job-tile[data-url]` + `a.jobTitle-link` + `#job-{id}-desktop-section-location-value`
 *            table template (older sites): `tr.data-row` + `a.jobTitle-link` + `span.jobLocation` + `span.jobDate`
 *   detail   GET https://{host}/job/{City}-{Title}/{id}/  → `span.jobdescription`
 */

export const CSB_PAGE_SIZE = 25;

export interface CsbListing {
  id: string;
  title: string;
  path: string;
  location: string | null;
  date: string | null;
}

/** A companySlug addresses a CSB site when it is a hostname (or URL) rather than `instance:companyId`. */
export function csbHostFromSlug(slug: string): string | null {
  const s = slug.trim();
  if (/^https?:\/\//i.test(s)) {
    try { return new URL(s).host.toLowerCase(); } catch { return null; }
  }
  if (!s.includes(':') && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s)) return s.toLowerCase();
  return null;
}

/** Last-resort company label from the host: "jobs.cargill.com" → "Cargill". */
export function companyFromHost(host: string): string {
  const parts = host.split('.');
  const label = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function buildCsbSearchUrl(host: string, opts: { keyword?: string; location?: string; startRow: number }): string {
  const q = new URLSearchParams({ q: opts.keyword ?? '', locationsearch: opts.location ?? '', startrow: String(opts.startRow) });
  return `https://${host}/search/?${q.toString()}`;
}

const clean = (s: string | undefined | null) => (s ?? '').replace(/\s+/g, ' ').trim() || null;
const idFromPath = (path: string) => (path.match(/\/(\d+)\/?$/) ?? [])[1] ?? null;

/** Parse one CSB search-results page (tile or table template). */
export function parseCsbSearchPage(html: string): { listings: CsbListing[]; total: number | null } {
  const $ = cheerio.load(html);
  const listings: CsbListing[] = [];
  const seen = new Set<string>();
  const push = (l: CsbListing) => { if (!seen.has(l.id)) { seen.add(l.id); listings.push(l); } };

  // Tile template.
  $('.job-tile[data-url]').each((_, el) => {
    const $el = $(el);
    const path = $el.attr('data-url') ?? '';
    const id = idFromPath(path);
    const title = clean($el.find('a.jobTitle-link').first().text());
    if (!id || !title) return;
    const location = clean($el.find(`[id$="-desktop-section-location-value"]`).first().text())
      ?? clean($el.find('.section-field.location div').last().text());
    const date = clean($el.find(`[id$="-desktop-section-date-value"]`).first().text());
    push({ id, title, path, location, date });
  });

  // Table template (older CSB sites).
  $('tr.data-row').each((_, el) => {
    const $el = $(el);
    const a = $el.find('a.jobTitle-link').first();
    const path = a.attr('href') ?? '';
    const id = idFromPath(path);
    const title = clean(a.text());
    if (!id || !title) return;
    push({ id, title, path, location: clean($el.find('span.jobLocation').first().text()), date: clean($el.find('span.jobDate').first().text()) });
  });

  const label = $('#tile-search-results-label').text() || $('.paginationLabel').text();
  const m = label.replace(/,/g, '').match(/of\s+(\d+)/i);
  return { listings, total: m ? Number(m[1]) : null };
}

export interface CsbJobPage {
  descriptionHtml: string | null;
  location: string | null;
  companyName: string | null;
  /** ISO date (yyyy-mm-dd) from `itemprop="datePosted"`, e.g. "Tue Oct 27 00:00:00 UTC 2026". */
  datePosted: string | null;
  /** Spec 5028: ISO timestamp from `itemprop="validThrough"`. */
  validThrough: string | null;
}

/** Title-case an all-lowercase org name ("cargill" → "Cargill"); leave mixed case alone. */
function orgName(raw: string | null): string | null {
  if (!raw) return null;
  return raw === raw.toLowerCase() ? raw.replace(/\b[a-z]/g, c => c.toUpperCase()) : raw;
}

/**
 * Pull description, location, company and post date from a CSB job page.
 * CSB pages carry schema.org microdata as `<meta itemprop=…>` tags rather
 * than JSON-LD.
 */
export function parseCsbJobPage(html: string): CsbJobPage {
  const $ = cheerio.load(html);
  const desc = $('span.jobdescription').first().html() ?? $('[data-careersite-propertyid="description"]').first().html();
  const meta = (prop: string) => clean($(`meta[itemprop="${prop}"]`).first().attr('content'));
  const addr = [meta('addressLocality'), meta('addressRegion'), meta('addressCountry')].filter(Boolean).join(', ') || null;
  const location = addr ?? clean($('[data-careersite-propertyid="location"]').first().text()) ?? clean($('.jobGeoLocation').first().text());
  const titleOrg = clean(($('title').first().text().split('|').pop() ?? '').trim());
  const toDate = (raw: string | null) => {
    const d = raw ? new Date(raw.replace(/ UTC /, ' GMT ')) : null;
    return d && !isNaN(d.getTime()) ? d : null;
  };
  const posted = toDate(meta('datePosted'));
  const validThrough = toDate(meta('validThrough'));
  return {
    descriptionHtml: desc && desc.trim() ? desc : null,
    location,
    companyName: orgName(meta('hiringOrganization') ?? titleOrg),
    datePosted: posted ? posted.toISOString().split('T')[0] : null,
    validThrough: validThrough ? validThrough.toISOString() : null,
  };
}

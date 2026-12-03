/**
 * Workday uses company-specific subdomains. The URL pattern is:
 *   https://{company}.wd{n}.myworkdayjobs.com/wday/cxs/{company}/{site}/jobs
 *
 * The company slug format for Workday is: {company}:{wd_number}:{site}
 * e.g., "tesla:5:Tesla" or "microsoft:1:External"
 */
import { Country, countryFromString, getCountryDisplayName } from '@ever-jobs/models';

/** Default page size for Workday pagination */
export const WORKDAY_PAGE_SIZE = 20;

/** Maximum number of public CXS detail requests in flight at once. */
export const WORKDAY_DETAIL_CONCURRENCY = 5;

/** Default headers for Workday API requests */
export const WORKDAY_HEADERS: Record<string, string> = {
  Accept: 'application/json',
  'Content-Type': 'application/json',
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129 Safari/537.36',
};

/**
 * Parse a Workday compound slug into its components.
 * Format: "{company}:{wd_number}:{site}"
 * Defaults: wd_number=5, site=External
 */
export function parseWorkdaySlug(slug: string): {
  company: string;
  wdNumber: string;
  site: string;
} {
  const parts = slug.split(':');
  return {
    company: parts[0],
    wdNumber: parts[1] ?? '5',
    site: parts[2] ?? 'External',
  };
}

/**
 * Build the Workday API URL for a given company.
 */
export function buildWorkdayUrl(company: string, wdNumber: string, site: string): string {
  return `https://${company}.wd${wdNumber}.myworkdayjobs.com/wday/cxs/${company}/${site}/jobs`;
}

/** Build the public CXS detail endpoint for a search result's external path. */
export function buildWorkdayDetailUrl(
  company: string,
  wdNumber: string,
  site: string,
  externalPath: string,
): string {
  const path = externalPath.startsWith('/') ? externalPath : `/${externalPath}`;
  return `https://${company}.wd${wdNumber}.myworkdayjobs.com/wday/cxs/${company}/${site}${path}`;
}

/**
 * Spec 5028: Workday's maintenance/outage page, served with HTTP 200 and
 * `text/html` in place of the CXS JSON ("Workday is currently unavailable.
 * We are experiencing a service interruption.").
 */
export function isWorkdayUnavailablePage(data: unknown): boolean {
  if (typeof data !== 'string') return false;
  return /workday is currently unavailable|experiencing a service interruption/i.test(data)
    || /^\s*<!doctype html/i.test(data);
}

/** "100 Salesforce, Inc." → "Salesforce, Inc." (Workday entity-code prefix). */
export function cleanWorkdayOrgName(name: string): string {
  const cleaned = name.trim().replace(/^\d{1,6}\s+(?=\S)/, '');
  return cleaned || name.trim();
}

/**
 * Public job URL → CXS detail API URL, or null when the URL is not a Workday
 * job page. Handles an optional locale segment ("/en-US/").
 */
export function workdayDetailApiFromJobUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = url.match(/^https:\/\/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/?#]+)(\/job\/[^?#]+)/i);
  if (!m) return null;
  const [, company, wd, site, path] = m;
  return `https://${company}.${wd}.myworkdayjobs.com/wday/cxs/${company}/${site}${path}`;
}

/**
 * Tenants probed in parallel during a country sweep (one small request each). 8 until Spec 5037,
 * which doubled the registry; Workday answers bursts from one IP with HTTP 429.
 */
export const WORKDAY_SWEEP_PROBE_CONCURRENCY = 4;
/** Tenants scraped in parallel during a country sweep (each also fetches details). */
export const WORKDAY_SWEEP_SCRAPE_CONCURRENCY = 4;

/** "India" → "India" when `location` is a country name, else null (free-text cities are not country filters). */
export function workdayCountryName(location: string | null | undefined): string | null {
  if (!location) return null;
  try {
    const c = countryFromString(location);
    if (c === Country.WORLDWIDE || c === Country.US_CANADA) return null;
    return getCountryDisplayName(c);
  } catch {
    return null;
  }
}

/** Facet tree as returned by the CXS `jobs` endpoint (values may nest further facets). */
export interface WorkdayFacet {
  facetParameter?: string;
  descriptor?: string;
  id?: string;
  count?: number;
  values?: WorkdayFacet[];
}

/** Workday's global Country reference id for India (same in every tenant; verified on salesforce and accenture). */
export const WORKDAY_COUNTRY_IDS: Readonly<Record<string, string>> = {
  india: 'c4f78be1a8f14da0ab49ce1162348a5e',
};

/** ISO prefixes some tenants use in location names ("IND.Pune", "IN-KA-Bangalore"). */
const COUNTRY_LOCATION_PREFIXES: Readonly<Record<string, string[]>> = {
  india: ['IND', 'IN'],
};

/**
 * Spec 5029: build `appliedFacets` that restrict a tenant to one country.
 *
 * Tenants name their facets differently: `locationCountry`, or a custom
 * `CF_-_REC_-_…_Country_…` on Salesforce. So the facet tree is searched for:
 *   1. a country-level value (global country id, or descriptor equal to the
 *      country name), giving `{ [param]: [id] }`;
 *   2. otherwise location values in that country ("India - Bangalore",
 *      "Bengaluru, India", "IND.Pune"), giving `{ [param]: [ids…] }`.
 * Returns null when the tenant has no openings in that country.
 */
export function findCountryFacet(
  facets: WorkdayFacet[] | null | undefined,
  countryName: string,
): { appliedFacets: Record<string, string[]>; count: number } | null {
  const name = countryName.trim().toLowerCase();
  const countryId = WORKDAY_COUNTRY_IDS[name];
  const prefixes = COUNTRY_LOCATION_PREFIXES[name] ?? [];
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cityRe = new RegExp(`^${esc}\\b|,\\s*${esc}$${prefixes.length ? `|^(?:${prefixes.join('|')})[.\\-]` : ''}`, 'i');

  let country: { param: string; id: string; count: number } | null = null;
  const cities = new Map<string, { ids: string[]; count: number }>();

  const walk = (list: WorkdayFacet[] | null | undefined) => {
    for (const f of list ?? []) {
      for (const v of f.values ?? []) {
        if (v.values) walk([v]);
        if (!f.facetParameter || !v.id) continue;
        const d = (v.descriptor ?? '').trim();
        if (!country && (v.id === countryId || d.toLowerCase() === name)) {
          country = { param: f.facetParameter, id: v.id, count: v.count ?? 0 };
        } else if (cityRe.test(d)) {
          const c = cities.get(f.facetParameter) ?? { ids: [], count: 0 };
          c.ids.push(v.id);
          c.count += v.count ?? 0;
          cities.set(f.facetParameter, c);
        }
      }
    }
  };
  walk(facets);

  const found = country as { param: string; id: string; count: number } | null;
  if (found) return { appliedFacets: { [found.param]: [found.id] }, count: found.count };
  const best = [...cities.entries()].sort((a, b) => b[1].count - a[1].count)[0];
  return best ? { appliedFacets: { [best[0]]: best[1].ids }, count: best[1].count } : null;
}

/**
 * Facet values that mark internships. "Trainee" and "Graduate" are left out:
 * in India those are mostly full-time entry-level roles.
 */
export const WORKDAY_INTERN_FACET_RE = /\b(intern|interns|internship|internships|student|students|apprentice|apprenticeship)\b/i;

/**
 * Spec 5033: a tenant's intern filter. Workday has no standard one; tenants
 * tag interns in `workerSubType` ("Student / Intern (Fixed Term)"),
 * `jobFamilyGroup` ("Intern"), `timeType` and so on (Intel, 2026-11-07).
 * Facet counts follow the facets already applied, so pass a response
 * filtered by country to get the intern count in that country. Searching
 * "intern" does not work: it matches "internal" and "international".
 *
 * Returns the facet with the most matching openings, or null when the tenant
 * tags no interns.
 */
export function findInternFacet(
  facets: WorkdayFacet[] | null | undefined,
): { appliedFacets: Record<string, string[]>; count: number } | null {
  const byParam = new Map<string, { ids: string[]; count: number }>();
  const walk = (list: WorkdayFacet[] | null | undefined) => {
    for (const f of list ?? []) {
      for (const v of f.values ?? []) {
        if (v.values) walk([v]);
        if (!f.facetParameter || !v.id || !(v.count ?? 0)) continue;
        if (/location/i.test(f.facetParameter) || !WORKDAY_INTERN_FACET_RE.test(v.descriptor ?? '')) continue;
        const e = byParam.get(f.facetParameter) ?? { ids: [], count: 0 };
        e.ids.push(v.id);
        e.count += v.count ?? 0;
        byParam.set(f.facetParameter, e);
      }
    }
  };
  walk(facets);
  const best = [...byParam.entries()].sort((a, b) => b[1].count - a[1].count)[0];
  return best ? { appliedFacets: { [best[0]]: best[1].ids }, count: best[1].count } : null;
}

/**
 * Split `total` jobs across tenants fairly: small tenants get everything
 * they have, and the rest is shared evenly among the big ones (Accenture
 * alone has ~33k India openings). Tenants are processed smallest first.
 */
export function allocateWorkdayQuotas(counts: Array<{ slug: string; count: number }>, total: number): Map<string, number> {
  const out = new Map<string, number>();
  const sorted = counts.filter((c) => c.count > 0).sort((a, b) => a.count - b.count);
  let remaining = Math.max(0, total);
  sorted.forEach((c, idx) => {
    const fair = Math.ceil(remaining / (sorted.length - idx));
    const q = Math.min(c.count, fair, remaining);
    if (q > 0) out.set(c.slug, q);
    remaining -= q;
  });
  return out;
}

/** Spec 5037: newest jobs every tenant gets on every sweep, so new postings show up within a cycle. */
export const WORKDAY_SWEEP_FRESH = 3;
/** Spec 5037: sweeps per full pass over a tenant's older jobs when the budget allows (12 × 2 h = a day). */
export const WORKDAY_SWEEP_CYCLES_PER_PASS = 12;
/** Spec 5037: one sweep cycle; the rotation window moves on once per cycle. Matches Ritwiz's 2-hour scrape. */
export const WORKDAY_SWEEP_CYCLE_MS = 2 * 60 * 60 * 1000;
/**
 * Spec 5037: deepest list position the rotation reads. CXS reports `total` as at most 2,000 on big
 * tenants (accenture: 2,000 against 33,622 India openings, 2026-11-07), so pages past it are not
 * relied on.
 */
export const WORKDAY_MAX_LIST_OFFSET = 2000;

/** Which part of one tenant's (country-filtered) job list a sweep reads. */
export interface WorkdayTenantPlan {
  /** Newest jobs, from offset 0. */
  fresh: number;
  /** Older-jobs window: `size` jobs from `start`, wrapping back to `fresh` at the end of the list. */
  start: number;
  size: number;
  /** List length the window wraps at: the tenant's count, capped at WORKDAY_MAX_LIST_OFFSET. */
  end: number;
}

const sumOf = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);

/**
 * Spec 5037: split one sweep's budget into reads per tenant. Every tenant first gets its newest
 * `fresh` jobs. The rest walks each tenant's older jobs in a window that moves on every `cycle`,
 * sized so a full pass takes about `cyclesPerPass` sweeps when the budget allows; budget still left
 * over is spread over the remaining older jobs. Successive sweeps therefore reach different jobs
 * instead of reading the same newest page, which kept Ritwiz at 12–33% of a tenant's India
 * openings (2026-11-19). Small budgets degrade to the old fair split.
 */
export function planWorkdaySweep(
  counts: Array<{ slug: string; count: number }>,
  budget: number,
  cycle: number,
  opts: { fresh?: number; cyclesPerPass?: number } = {},
): Map<string, WorkdayTenantPlan> {
  const freshN = Math.max(0, opts.fresh ?? WORKDAY_SWEEP_FRESH);
  const perPass = Math.max(1, opts.cyclesPerPass ?? WORKDAY_SWEEP_CYCLES_PER_PASS);
  const live = counts
    .filter((c) => c.count > 0)
    .map((c) => ({ slug: c.slug, end: Math.min(c.count, WORKDAY_MAX_LIST_OFFSET) }));

  const fresh = allocateWorkdayQuotas(live.map((c) => ({ slug: c.slug, count: Math.min(c.end, freshN) })), budget);
  let left = Math.max(0, budget - sumOf(fresh));
  const rest = new Map(live.map((c) => [c.slug, c.end - (fresh.get(c.slug) ?? 0)]));

  const windows = allocateWorkdayQuotas(
    live.map((c) => ({ slug: c.slug, count: Math.ceil(rest.get(c.slug)! / perPass) })),
    left,
  );
  left -= sumOf(windows);
  if (left > 0) {
    const extra = allocateWorkdayQuotas(
      live.map((c) => ({ slug: c.slug, count: rest.get(c.slug)! - (windows.get(c.slug) ?? 0) })),
      left,
    );
    for (const [slug, n] of extra) windows.set(slug, (windows.get(slug) ?? 0) + n);
  }

  const plans = new Map<string, WorkdayTenantPlan>();
  for (const c of live) {
    const f = fresh.get(c.slug) ?? 0;
    const r = rest.get(c.slug)!;
    const size = Math.min(windows.get(c.slug) ?? 0, r);
    if (f + size === 0) continue;
    const start = r > 0 && size > 0 ? f + ((cycle * size) % r) : f;
    plans.set(c.slug, { fresh: f, start, size, end: c.end });
  }
  return plans;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Format a Date as an ISO calendar date (YYYY-MM-DD, UTC).
 * Returns null for an Invalid Date (e.g. a day offset that left the
 * representable ECMAScript date range) instead of letting
 * `.toISOString()` throw a RangeError.
 */
function toIsoDate(date: Date): string | null {
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().split('T')[0];
}

/**
 * ISO-shaped absolute date: `YYYY-MM-DD`, optionally followed by a time
 * part (`T`/space separator, optional seconds, fraction and zone). Only
 * this shape is accepted by the absolute-date fallback — `Date.parse`
 * of non-ISO strings (e.g. "May 20, 2026") uses host-LOCAL time, which
 * would make the result drift with the host timezone (NFR-1 / NFR-3).
 */
const ISO_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;

/**
 * Validate that an ISO-shaped Y/M/D triple is a real calendar date
 * (rejects e.g. 2026-02-30, which V8's legacy parser would otherwise
 * roll over into March in local time). TZ-independent.
 */
function isRealUtcDate(year: number, month: number, day: number): boolean {
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

/**
 * Parse Workday's `postedOn` field into an ISO calendar date (YYYY-MM-DD).
 *
 * The job-list endpoint returns relative human-readable labels rather than
 * dates — live probe of the public API on 2026-06-11 confirmed the shapes
 * "Posted Today", "Posted Yesterday", "Posted 3 Days Ago" and
 * "Posted 30+ Days Ago". Matching is case-insensitive and tolerant of
 * irregular whitespace. Day arithmetic is UTC-based off `now` (defaults to
 * the current time) so results do not drift with the host timezone.
 *
 * - "Posted Today"        -> ISO date of `now`
 * - "Posted Yesterday"    -> `now` minus 1 day
 * - "Posted N Days Ago"   -> `now` minus N days (null if the offset leaves
 *                            the representable ECMAScript date range)
 * - "Posted N+ Days Ago"  -> null (open lower bound — a concrete date would
 *                            fabricate precision the source never provided)
 * - other strings         -> ISO-shaped absolute date (`YYYY-MM-DD`, optional
 *                            time part) -> that calendar date as written;
 *                            anything else -> null (non-ISO formats are
 *                            host-TZ-dependent under `Date.parse`)
 * - null/undefined/empty  -> null
 *
 * Never throws.
 */
export function parseWorkdayPostedOn(
  postedOn?: string | null,
  now: Date = new Date(),
): string | null {
  if (!postedOn) return null;

  const normalized = postedOn.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!normalized) return null;

  if (normalized === 'posted today') {
    return toIsoDate(now);
  }

  if (normalized === 'posted yesterday') {
    return toIsoDate(new Date(now.getTime() - MS_PER_DAY));
  }

  const relativeMatch = normalized.match(/^posted (\d+)(\+)? days? ago$/);
  if (relativeMatch) {
    // "N+ Days Ago" is a lower bound only — no exact date can be derived.
    if (relativeMatch[2]) return null;
    const days = parseInt(relativeMatch[1], 10);
    return toIsoDate(new Date(now.getTime() - days * MS_PER_DAY));
  }

  const isoMatch = postedOn.trim().match(ISO_DATE_RE);
  if (isoMatch) {
    const [, year, month, day] = isoMatch;
    if (isRealUtcDate(Number(year), Number(month), Number(day))) {
      return `${year}-${month}-${day}`;
    }
  }

  return null;
}

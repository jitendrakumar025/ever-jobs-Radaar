# Spec 5029: Workday country sweep ("Workday jobs in India", no company needed)

| Field | Value |
| --- | --- |
| Spec ID | 5029 |
| Slug | workday-country-sweep |
| Status | implemented |
| Owner | agent |
| Created | 2026-11-07 |
| Last updated | 2026-11-09 |

## Problem
The owner wants every Workday-hosted job located in India without naming companies. Workday has no cross-tenant search: each employer runs `{company}.wd{N}.myworkdayjobs.com/{site}`. The plugin only worked per `companySlug` and ignored `location`.

## Findings (live, 2026-11-07)
- **Country facets.** CXS `jobs` responses carry facets. The country facet's name is tenant-specific (`locationCountry`, or `CF_-_REC_-_LRV_-_Job_Posting_Anchor_-_Country_…` on Salesforce). India's value id `c4f78be1a8f14da0ab49ce1162348a5e` is the same in every tenant.
  - Salesforce: 88 India jobs via the facet, versus 223 via `searchText=India` (which over-matches).
- **Status codes:**
  - HTTP 422 means the tenant is not on that data centre.
  - 404 means a wrong site name.
  - 200 HTML "Workday is currently unavailable." means weekend maintenance (wd1/wd3/wd5 on 2026-11-07, while wd12/wd103 were up).
- **Accenture (wd103) has 33,622 India openings.**

## Scope / contracts
- **`scrape(input)` modes:**
  - `companySlug` set → that tenant, India-filtered when `location` names a country;
  - no slug and a country `location` → registry sweep;
  - neither → empty, with a warning.
- **Sweep:**
  1. Probe every `WORKDAY_TENANTS` entry: one `limit: 1` request each, 8 at a time.
  2. Classify each as ok / none / unavailable / not_found / error.
  3. Share `resultsWanted` with `allocateWorkdayQuotas`: small tenants take all their jobs, big ones split the rest evenly.
  4. Scrape tenants 4 at a time, list filtered by the facet plus detail enrichment.
  5. Log a tally, and warn about tenants in maintenance.
- **`findCountryFacet`:** a country-level value first (global id or exact name); otherwise in-country location values ("India - Bangalore", "Bengaluru, India", "IND.Pune"; not "Indianapolis").
- **Registry** (`workday-tenants.ts`):
  - 2 `verified` (Accenture, Salesforce);
  - 2 `scraped` (Intel, CrowdStrike);
  - 85 `tenant-only` (the tenant exists on that data centre; the site name still needs confirming once maintenance ends).
  - Wrong or empty entries cost one request per run.
- **Backend:** a separate query `{ siteType: ["workday"], location: "India", resultsWanted: 300 }`. ever-jobs routes explicit `siteType` to ATS plugins even without a slug.

## Non-goals
- Automatic tenant discovery: there's no public index, and web search ignores `site:`.
- Non-India country ids beyond the generic exact-name match.

## Test plan
- `workday-country-sweep.spec.ts`:
  - facet discovery (custom country facet, city fallback, Indianapolis negative, none);
  - quota maths;
  - a full sweep with mixed outcomes (India facet applied, budget shared, maintenance warning);
  - refusing a worldwide sweep;
  - single tenant plus country.
- The existing Workday suites still pass (63 tests in total).
- Live: a 20-job sweep in 36 s, 10 Salesforce + 10 Accenture, 20/20 India-located, 20/20 with descriptions; 87 tenants skipped (maintenance).
- Backend: 114/114 tests, build.

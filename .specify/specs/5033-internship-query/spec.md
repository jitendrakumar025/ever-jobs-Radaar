# Spec 5033: A separate internship query every scrape cycle

| Field | Value |
| --- | --- |
| Spec ID | 5033 |
| Slug | internship-query |
| Status | implemented |
| Owner | agent |
| Created | 2026-11-07 |
| Last updated | 2026-11-09 |

## Problem
Search boards return mostly full-time roles, so only about 1% of new jobs were internships (327 of 28,048 over 14 days, 2026-11-07). The owner first proposed alternating full-time and internship cycles every 2 hours.

## Decision
Keep the 4-hour cycle and add one internship-only query to every cycle. Full-time scraping is not halved, internships are refreshed every cycle, and no scheduler change is needed.

## Scope / contracts

### ever-jobs: `jobType=internship` on every board in the query
| Source | How it filters |
|---|---|
| Internshala | Already honoured `input.jobType` |
| LinkedIn, Indeed, Glassdoor, Google | Pass `input.jobType` to the site, but need the query below to return internships |
| Dover board | Client-side on the board's own `employment_type` |
| himalayas | `q=intern` plus a whole-word check on `employmentType` and title |
| Naukri | Keyword `internship` when no term is given; keeps intern-titled or -tagged jobs |
| startup.jobs | Whole-word check on the role part of the feed title |
| Workday | Each tenant's intern facet, on top of the country facet |

**Workday:** there is no standard intern filter. Tenants tag interns in `workerSubType`, `jobFamilyGroup` or similar, so `findInternFacet` matches facet values against intern/student/apprentice. Trainee and Graduate are excluded because in India those are mostly full-time. Facet counts follow the facets already applied, so the lookup is made on a country-filtered response (one extra request per tenant). Tenants with no intern facet are skipped. Searching the text "intern" is not used: it matches "internal" and "international".

Sources that filter themselves set `jobType: [internship]` on their results.

### Ritwiz Backend
- `EverJobsSearchInput` and `SearchQuery` gain `jobType` and `country`, passed through `searchBoardInputs`.
- `config/search-queries.json` has two internship queries, because the boards need different inputs (verified live 2026-11-09):
  - Internshala, Naukri, Dover board, himalayas, startup.jobs, Workday: no keyword, 100 results per board.
  - LinkedIn, Indeed, Glassdoor, Google: keyword `intern`, `country: INDIA`, 50 results per board. With an empty keyword LinkedIn ignores its internship filter and returns full-time roles. Without the country Indeed searches its US site and finds nothing.
- The main query also sends `country: INDIA`. Without it Indeed searched its US site and returned nothing (15 of 15 with the country, 0 without, live 2026-11-09). It also selects India for Adzuna and Careerjet once they have API keys, and for Glassdoor.
- `deriveRoleType(jobType, title, requestedJobType)`: a job from an internship search is `intern` unless the job itself states another type.
- On merge, an intern sighting upgrades `role_type` from `fulltime` to `intern`. It never downgrades, because general queries give no type for most jobs.

## Known limits (live, 2026-11-09)
- Glassdoor (location lookup 404) and Google (pagination fails) returned nothing locally on every variant, including with no internship filter, so they add no internships until repaired.
- startup.jobs reads a fixed feed of about 50 recent items, which had no internships on the day of the check.

## Out of scope
- `ycombinator` and `remotive`, which have no way to filter by job type.
- Backfilling `role_type` on existing jobs. They upgrade when next seen by the internship query.

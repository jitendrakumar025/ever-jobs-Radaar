# Spec 5030: Dover startup job board (jobs.dover.com) source — `doverjobs`

| Field | Value |
| --- | --- |
| Spec ID | 5030 |
| Slug | source-doverjobs |
| Status | implemented |
| Owner | agent |
| Created | 2026-11-07 |
| Last updated | 2026-11-09 |

## Problem
jobs.dover.com is Dover's public board of verified, actively hiring startups (Seed to Series B+), covering every company that hires through Dover. The owner wants it as a new source. The existing `dover` plugin is a single-company ATS scraper whose careers API now returns 404. It cannot list the board.

## Findings (live, 2026-11-07, via the site's own network calls)
- The site is a single-page app; data comes from a public JSON API that plain HTTP can reach (no bot wall):
  - `GET https://jobs.dover.com/api/v1/job-board/jobs/?limit=≤100&offset=N[&ordering=recent|popular|salary_high][&q=keyword]`
    → `{ count, next, results[] }`. The whole board is 498 jobs.
  - Each result has `id`, `title`, `locations[{ location_type: REMOTE|IN_OFFICE|HYBRID, location_option{ display_name, location_type: CITY|COUNTRY, city, state, country (ISO-2) }, is_primary }]`, `workplace_type`, `employment_type` (FULL_TIME / INTERNSHIP / CONTRACT / PART_TIME / null), `compensation{ lower_bound, upper_bound, currency_code, salary_range_type }`, `client{ name, slug, logo }` and `date_posted`.
  - `GET …/job-board/jobs/{id}/` → the same fields plus `user_provided_description` (HTML). An unknown id returns 404.
- The site's own location filter (`location_option_id` from `…/jobs/locations/?q=India`) matched only the 18 "Remote (India)" jobs. Filtering by `location_option.country == "IN"` finds **47 India jobs** from 21 companies (30 on-site, 18 remote, 3 hybrid).
- Public job page: `https://jobs.dover.com/{client.slug}/{id}`. `app.dover.com/apply/{slug}/{id}` redirects there.

## Scope / contracts
- New board plugin `@ever-jobs/source-doverjobs`, `Site.DOVER_JOBS = 'doverjobs'`, registered in the four standard places.
- **`scrape(input)`:**
  - page through the list, 100 per page, newest first, with `q=input.searchTerm` when given;
  - filter client-side:
    - a country `location` → keep jobs with any location in that ISO-2 country;
    - any other `location` → case-insensitive match on location names;
    - `isRemote` → `workplace_type === REMOTE`;
  - stop at `resultsWanted` matches or when the list ends;
  - fetch the detail for each kept job (5 at a time, `Promise.allSettled`). A failed detail keeps the job without a description.
- **Mapping:**
  - id `doverjobs-{id}`;
  - company from `client.name`, logo from `client.logo`;
  - `jobUrl` = `applyUrl` = `https://jobs.dover.com/{slug}/{id}`;
  - location from the primary location (else the first);
  - `isRemote` from `workplace_type`;
  - `jobType` / `employmentType` from `employment_type`;
  - compensation from the bounds and `salary_range_type`;
  - `datePosted` as YYYY-MM-DD;
  - description in the requested format.
- **`checkLiveness`:** the detail endpoint for that id; 404 means expired, 200 means active.
- **Backend:** add `doverjobs` to the India board query.

## Non-goals
- Fixing the single-company `dover` ATS plugin. Lead: `app.dover.com/api/v1/careers-page-slug/{slug}` answers 200.
- Candidate reviews and ratings.

## Test plan
- **Unit:** fixtures trimmed from live responses. Covers pagination, the India filter (city on-site, remote India, non-India excluded), keyword passthrough, detail hydration, mapping (URL, compensation in INR, internship type), detail-failure fallback and `checkLiveness` (200/404).
- **Live e2e:** an India scrape returns India-located jobs with descriptions.
- **Backend:** tests and build.

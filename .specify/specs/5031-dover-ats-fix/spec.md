# Spec 5031: Repair the single-company Dover ATS plugin (`dover`)

| Field | Value |
| --- | --- |
| Spec ID | 5031 |
| Slug | dover-ats-fix |
| Status | implemented |
| Owner | agent |
| Created | 2026-11-07 |
| Last updated | 2026-11-09 |

## Problem
`source-ats-dover` read `app.dover.com/api/v1/careers-page/{slug}`, which returns 404 for every tenant. Its JSON-LD fallback finds nothing either, because the board is a single-page app. The plugin returned 0 jobs for real companies (`docs/analysis/2026-11-06-scraper-health-local.md`).

## Findings (live, 2026-11-07, from the careers page's own network calls)
The current careers-page protocol has three steps:
1. `GET https://jobs.dover.com/api/v1/careers-page-slug/{slug}` → `{ id (client id), slug, name, logo }`, or 404 for an unknown slug.
2. `GET /api/v1/job-groups/{clientId}/job-groups` → `[{ name, jobs[{ id, title, locations, workplace_type, is_published, is_sample }] }]`.
3. `GET /api/v1/inbound/application-portal-job/{jobId}` (no trailing slash) → `{ title, user_provided_description, locations, compensation{…, employment_type}, client_name, client_domain, created, active }`, or 404.
   - The job-board detail endpoint (`/job-board/jobs/{id}/`) returns 404 for careers-only jobs (1 of Peakflo's 7), so it can't be used here.
- **Rate limit:** Dover answers HTTP 429 after about 11 rapid requests.

## Scope / contracts
- **Primary path:** the three-step protocol.
  - Drop jobs with `is_published === false`, `is_sample`, or a detail saying `active === false`.
  - Apply `resultsWanted` before fetching details.
  - Details are fetched 2 at a time, with a 0.5–1 s pause between batches, using `Promise.allSettled`.
  - The HTTP client retries 429/5xx 4 times with exponential backoff (2–16 s).
  - The old feed and JSON-LD readers stay as fallbacks for unknown slugs.
- **Mapping additions:**
  - public `jobUrl` = `applyUrl` = `https://jobs.dover.com/{slug}/{id}`;
  - `companyUrl` from `client_domain`;
  - compensation;
  - `jobType` from the compensation's employment type;
  - `datePosted` from `created`.
- **`checkLiveness`:** the application-portal job. 404 or `active: false` means expired; 200 and active means active.
- **The `doverjobs` board plugin** gets the same rate-limit handling.

## Test plan
- `dover-careers-page.spec.ts`:
  - fixtures trimmed from Peakflo;
  - the three-step flow, with sample and draft jobs dropped;
  - India internship mapping (URL, company website, INR, internship type, description);
  - `active: false` skipped and a failed detail kept;
  - `resultsWanted` applied before details;
  - board URL input;
  - unknown slug;
  - liveness (200, inactive, 404).
- The existing e2e still passes; 21/21 across both Dover plugins.
- **Live:**

  | Company | Jobs | With description |
  |---|---|---|
  | Peakflo | 7 | 7 |
  | Needletail | 7 | 7 |
  | Kulfi | 7 | 7 |
  | Taiv | 11 | 10 |
  | SemiAnalysis | 30 | 30 (after the rate-limit fix; previously 10/20) |

  Bench (careers page not public) returns 0, and an unknown company returns 0. Liveness reads active.

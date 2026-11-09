# Spec 5026: Scraper P0 data-quality fixes (job type, identity, snippet-only descriptions)

| Field | Value |
| --- | --- |
| Spec ID | 5026 |
| Slug | scraper-p0-data-quality |
| Status | implemented |
| Owner | agent |
| Created | 2026-11-06 |
| Last updated | 2026-11-09 |

## Problem and success criteria
A read-only audit of the downstream Ritwiz `JobPost` store (83,282 rows, 2026-11-06; see `docs/analysis/2026-11-06-jobpost-quality-and-new-ats.md`) found four P0 defects.

1. **Job type.** `role_type` was `fulltime` for 83,252 of 83,282 rows. Most source plugins never set `JobPostDto.jobType`, and the consumer defaults to full-time. Even Internshala internships were stored as full-time.
2. **Identity.** The same `site + sourceJobId` lived in more than one JobPost doc: 150 himalayas groups, 127 naukri, 58 workingnomads. Cause: the consumer looked up jobs only by the content-derived canonical key (`company|title|location`), which drifts when a source rotates a multi-location job's primary location or edits the title.
3. **Snippet-only descriptions.** 100% of the 8,575 startupjobs rows were under 300 chars, because only the RSS snippet was stored.
4. **Tier A (ATS) ingestion dead since 2026-07-27.** 3 of the 5 seeds in the consumer's `config/companies.json` return HTTP 404 from the ATS APIs. Stripe and Airbnb still work but have not been observed since 07-27.

Success means:
- jobs carry a `jobType` whenever the source or title gives evidence;
- re-observations of a source job never create a second JobPost;
- startupjobs descriptions are the full posting whenever the detail page is reachable;
- the consumer's seed list contains only verified live boards.

## Scope
**ever-jobs:**
- A shared `inferJobTypes` / `parseEmploymentTypes` / `inferJobTypesFromTitle` in `@ever-jobs/common`.
- `JobsService` post-processing fills `jobType` only when the plugin left it empty.
- Internshala tags its jobs from the detail-URL kind: internship, job, or part-time.
- startupjobs does best-effort JSON-LD detail enrichment: description, employment type, structured location, exact `datePosted`.

**Ritwiz Backend** (`C:/CodeStorage/ritwiz_radaar/Backend`, a separate repo):
- `deriveRoleType(jobType, title)`;
- `upsertJob` looks up by source observation (`sources.site + sources.sourceJobId`) before the canonical id;
- dead Tier A seeds removed, and a verified candidate list added in `config/companies.candidates.json` (not loaded).

## Contracts
- `inferJobTypes({ jobType, employmentType, title })`:
  - plugin `jobType` always wins;
  - otherwise the parsed `employmentType` label (comma/slash lists, `FULL_TIME`, `Full-time`, `Contractor`, `Freelance`, `Intern`, enum aliases);
  - otherwise strong title signals;
  - otherwise `null`. It never defaults to full-time.
- Title signals are conservative:
  - `Intern`, `Internship`, `Werkstudent`, `Praktikum`, `Apprentice` → internship;
  - `part-time` → part-time;
  - `freelance`, `contract-to-hire`, or "contract" used as a qualifier ("(Contract)", "- Contract") → contract;
  - temp/seasonal as a qualifier → temporary.
  - "Contract Manager", "Internal Auditor" and "International …" infer nothing.
- startupjobs detail fetch:
  - batches of 3 with `Promise.allSettled`, 2 attempts per page, 300–900 ms between batches;
  - any failure (e.g. a Cloudflare 403) keeps the feed snippet;
  - JSON-LD location replaces the feed label, which embeds salary text.
- Backend `findBySourceObservation(col, site, sourceJobId)`:
  - returns the most-recently-seen doc holding that observation, or `null` when `sourceJobId` is empty;
  - requires a multikey index `{ 'sources.site': 1, 'sources.sourceJobId': 1 }` on `JobPost`, owned by the main ritwiz Prisma schema.

## Non-goals
- New `role_type` values beyond `fulltime | intern`. The main-repo schema owns them; see Q-5026-1.
- Merging the existing legacy duplicate docs (a data migration; see Q-5026-2).
- Changing reaper windows. Prod uses a 30-day search-board window via env; see Q-5026-3.
- Detail fetches for hackernews/joinrise/undp/powertofly/coroflot/cryptocurrencyjobs. HN items link to pages without JobPosting JSON-LD, and the joinrise API returned 504 during the investigation.
- Any P1 hygiene item: entity decoding, company-name validation, title cleaning, company domain.

## Test plan
- ever-jobs unit tests:
  - `packages/common/__tests__/job-type-inference.spec.ts`: label parsing, title positives and negatives, precedence, null on no evidence;
  - `JobsService.postProcessJobType` cases in `apps/api/src/jobs/__tests__/jobs.service.spec.ts`;
  - `packages/plugins/source-startupjobs/__tests__/startupjobs.service.spec.ts`: JSON-LD fixture captured live, PLAIN vs HTML, salary-polluted feed location replaced, challenge page leaves the job untouched.
- One live probe against startup.jobs to confirm enrichment end-to-end.
- Backend `scripts/scrape-quality.test.cjs` (node:test):
  - `deriveRoleType` positives and negatives;
  - mapper passes the title through;
  - the himalayas location-rotation case merges into one doc;
  - cross-source canonical dedup still works;
  - legacy-duplicate tie-break.
- Backend typecheck, build and the existing 93-test suite.

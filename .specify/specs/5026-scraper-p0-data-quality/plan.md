# Plan — Spec 5026

| Field | Value |
| --- | --- |
| Spec ID | 5026 |
| Slug | scraper-p0-data-quality |
| Status | implemented |
| Owner | agent |
| Created | 2026-11-06 |
| Last updated | 2026-11-09 |

## Phase 1 — ever-jobs (this repo)
1. Add `packages/common/src/utils/job-type-inference.ts` and export it from the utils barrel.
2. Call `postProcessJobType` from `JobsService.searchJobs` next to the salary post-processing. This is the single choke point for the REST, GraphQL, async and aggregator paths.
3. Internshala: derive `jobType` from the detail URL and the part-time tag.
4. startupjobs: `enrichFromDetailPages` and `applyDetail` (public for unit tests), plus concurrency/attempt constants.

## Phase 2 — Ritwiz Backend (separate repo, not committed by the agent)
1. `deriveRoleType(jobType, title)` in `src/pipeline/map-ever-jobs-job.ts`.
2. `findBySourceObservation` and a source-first lookup in `upsertJob` (`src/store/job-store.ts`).
3. `config/companies.json`: drop the 404 seeds (spotify@greenhouse, netflix@lever, shopify@greenhouse), add spotify@lever, and write `config/companies.candidates.json` (72 verified boards with India roles).

## Rollout order (important)
1. Create the `JobPost` index `{ 'sources.site': 1, 'sources.sourceJobId': 1 }` **directly in MongoDB** before deploying the Backend change. Prisma cannot index paths inside `sources Json`. Without the index, every upsert does a collection scan (measured: 83,787 docs, 888 MB, ~130 ms per lookup).
2. Deploy ever-jobs. It is backward compatible: it only fills fields that were empty.
3. Deploy the Backend.
4. Confirm `ENABLE_TIER_A_SCRAPING` is `true` in the prod scrape-cycle job.

## Risks
- **Title inference false positives.** Mitigated by conservative patterns and negative tests.
- **Cloudflare blocking startup.jobs detail pages.** It is best-effort and the snippet is kept. Each scrape costs up to `resultsWanted` extra requests (30 per cycle in prod).
- **Legacy duplicates stay until reaped.** The newest-seen doc wins, so the others stop being refreshed and age out.

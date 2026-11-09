# Tasks
- [x] Shared job-type inference helpers in `@ever-jobs/common`, with unit tests.
- [x] `JobsService.postProcessJobType`, with unit tests.
- [x] Internshala `jobType` from the listing kind.
- [x] startupjobs JSON-LD detail enrichment, with fixture tests and a live probe.
- [x] Backend `deriveRoleType(jobType, title)`, with tests.
- [x] Backend source-observation-first identity lookup, with tests.
- [x] Backend Tier A seeds: remove the 404s, write the verified candidate list.
- [ ] Owner: add the `sources.site + sources.sourceJobId` index in the main ritwiz Prisma schema (Q-5026-2).
- [ ] Owner: confirm `ENABLE_TIER_A_SCRAPING` in prod and choose which candidates to enable (Q-5026-4).
- [ ] Owner: decide on extra `role_type` values (Q-5026-1) and the reaper window (Q-5026-3).
- [ ] Optional: a one-off merge of the legacy duplicate docs (dry run first).

## Validation (2026-11-06)
- ever-jobs: 34 new common/startupjobs tests and 4 new `postProcessJobType` tests pass.
- `jobs.service.spec.ts` has 9 **pre-existing** `searchJobs` failures. `createService` passes no `PluginRegistry`, and the suite fails the same way on the unmodified file.
- Live startupjobs probe: 9/9 jobs enriched, descriptions 1.6k–7.5k chars (previously under 300), all with `jobType`.
- Backend: 7 new node:test cases pass, `tsc --noEmit` is clean, the build passes, and the existing 93 tests pass.
- Nothing is deployed or committed. No production database writes; the audit used read-only queries.

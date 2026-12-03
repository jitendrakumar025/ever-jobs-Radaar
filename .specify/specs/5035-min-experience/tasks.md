# Tasks
- [x] Enrichment prompt, schema (required, nullable) and parser for `min_experience_years`; top-level write; absent answers leave the value alone.
- [x] Experience-only backfill: own Vertex batch and `PipelineState` slot, submit after enrichment, ingest after enrichment in the checker.
- [x] Tests: 4 field tests, 6 backfill tests, 1 checker test. All 145 Backend tests pass.
- [x] Docs: Backend `docs/cloud-run.md`, `README.md`.
- [ ] Owner: add `min_experience_years Float?` to the JobPost Prisma model.
- [x] After the Backend deploy: flagged 54,836 active jobs without a value (54,356 already enriched and selectable by the backfill; 480 awaiting enrichment), 2026-11-10.
- [ ] Check the next `aca-submit-batch` run records `pendingExperienceBatchHandle`.
- [ ] Check values on the first enriched and backfilled jobs.

# Tasks
- [x] ever-jobs: `Idempotency-Key` header on submit, key as search id, duplicate key returns the original. Store and controller tests; the test database now rejects duplicate ids like MongoDB.
- [x] Backend: `submitKey` saved before sending, client retries under the key, resend of unknown submissions with a saved key. 5 new recovery tests.
- [x] Docs: runbook API section, Backend `docs/cloud-run.md` and `docs/scrape-search.prisma`.
- [x] Deploy ever-jobs, then the Backend (owner, 2026-11-10).
- [x] Remove the 92 orphaned results: acknowledged the same way the store does, 92 files and 1,160 chunks (291.8 MB) deleted, 2026-11-10 08:4x UTC. The 08:30 cycle had already collected all 10 companies (still on the old Backend code).
- [ ] Check the next cycle saves `submitKey` and creates `ritwiz-…` search ids, with no `submission_unknown`.

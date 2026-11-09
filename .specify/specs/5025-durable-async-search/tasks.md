# Tasks
- [x] Add storage contract and plugin registration.
- [x] Persist submissions, requests, result pointers and fenced leases with majority writes.
- [x] Retain completed results until acknowledgement; implement resumable cleanup.
- [x] Recover interrupted requests on worker startup and periodic polling.
- [x] Update controller without changing submit/poll wire shapes for existing clients.
- [x] Add backend ACK after ingestion checkpoint and before GCS cleanup.
- [x] Add isolated tests and run relevant regression checks and API build.
- [x] Document Mongo collections, env/secrets, retention, rollout ordering and verification; update docs index/log/questions.

## Validation (2026-10-17)
- 40 provider local fixture/worker/controller tests passed.
- API TypeScript check and Nest API build passed.
- 93 backend recovery/enrichment/matching tests and backend build passed.
- Storage tests block MongoClient construction; no live database test ran.
- ESLint could not run because the repository has no ESLint configuration file.
- Images have not been deployed; Atlas connectivity and actual GridFS behavior remain deployment checks.

## Null option regression
- [x] Reproduce the null error with local BSON/controller tests and a storage serialization test.
- [x] Accept null options from existing records and omit undefined values on new request inserts.
- [x] Run targeted regression tests, typecheck/build and document provider-only deployment.

Null-option validation: the local BSON regression reproduced the exact null/toLowerCase failure before the fix. After the fix, all 49 targeted tests and API typecheck/build pass. No database connection, deployment or restart was performed.

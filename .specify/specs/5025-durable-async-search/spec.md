# Spec 5025: Durable asynchronous searches

| Field | Value |
| --- | --- |
| Spec ID | 5025 |
| Slug | durable-async-search |
| Status | implemented |
| Owner | agent |
| Created | 2026-10-17 |
| Last updated | 2026-11-09 |

## Problem and success criteria
Async searches currently keep status/results in process memory and delete records one hour after submission. A restart or a late consumer loses results. Accepted searches and completed results must survive API restarts and remain available until the consumer explicitly acknowledges durable ingestion.

## Scope
Add a replaceable MongoDB/GridFS async-search storage plugin, a recoverable worker using expiring Mongo leases, and an acknowledgement endpoint. Preserve POST /api/jobs/search/submit and GET /api/jobs/search/submit/:jobId response compatibility. The Radaar backend acknowledges only after all JobPost writes are committed. Use the existing Atlas infrastructure, an explicitly configured database, and majority writes. No age-based deletion of unacknowledged results.

## Contracts
POST persists input/options before 202 and returns jobId. Workers claim pending records using fenced expiring leases and heartbeat. Restarted workers rerun interrupted searches under the same ID. Completed GridFS JSON is written before status becomes done. GET returns pending, done with result, or failed with error. POST /api/jobs/search/submit/:jobId/ack acknowledges a done result, deletes its raw file, and retains an acknowledged tombstone. Duplicate acknowledgements succeed; pending/failed acknowledgements conflict; unknown ID is not found. Existing API-key guard protects the new route. API reports acknowledged state only after durable ingestion is confirmed by the caller.

## Failure handling
Never fall back to volatile memory when storage is unavailable. Do not TTL-delete pending or unacknowledged completed results. Expired worker leases are recoverable. Stale workers cannot overwrite newer attempts. GridFS uploads use an attempt-specific ID recorded before upload so a replacement worker can recover completed uploads or remove incomplete chunks. Cleanup and acknowledgement must be restart-safe. Database outages leave work recoverable. Submission-response loss remains ambiguous without an idempotency contract (not part of this change).

## Non-goals
No webhook, no new cloud scheduler, no browser-page-level resume, no exactly-once external scraping guarantee, no migration of previously lost in-memory records, no deployment or secret changes during implementation.

## Test plan
Unit tests with independent plugin instances sharing durable fake storage: restart after submit, restart after completed upload, late collection without TTL, stale lease fencing, cleanup retries, pending ACK rejection, repeated ACK success, failed persistence never reports done. Worker tests for reclaim after restart and bounded local concurrency. Controller route compatibility tests. Storage contract tests use only an in-memory driver fixture; MongoClient construction is blocked in that suite. No real database tests or production writes. Run API build and relevant existing tests. Backend tests confirm ACK occurs after DB commit and is retried before GCS cleanup.

## Null option regression (2026-10-17)
MongoDB driver writes use ignoreUndefined=false by default: omitted dedup/liveness/legitimacy properties become BSON null. The restored worker request must treat null like absent input, keeping dedup=true and liveness/legitimacy=false. New search inserts must omit undefined fields, including nested request fields. Existing explicit true/false strings retain their meaning. No production data migration or automatic retry of failed searches is in scope.

Regression checks use the real BSON serializer locally to reproduce the Mongo wire representation, then execute the controller worker callback with mocked scraping and storage. Each nullable option is checked independently. A storage write test asserts undefined fields are omitted. Run the relevant provider suites, typecheck and API build; no database connection is needed.

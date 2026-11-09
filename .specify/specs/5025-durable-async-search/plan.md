# Plan

| Field | Value |
| --- | --- |
| Spec ID | 5025 |
| Slug | durable-async-search |
| Status | implemented |
| Owner | agent |
| Created | 2026-10-17 |
| Last updated | 2026-11-09 |
1. Define async-search request/result/store contract in models and implement store-async-mongo plugin with Mongo leases, GridFS payloads and acknowledgement cleanup.
2. Wire Nest storage provider, durable worker and existing submit/poll controller; add ACK route, configuration and deployment runbook for rz-ever-jobs.
3. Update Radaar backend to acknowledge after committed ingestion, preserving old-provider compatibility.
4. Test restart/lease/retention/cleanup behavior and API build; document validation and operational limits.

5. Reproduce null option parsing with a real local BSON round-trip; support legacy null options and omit undefined request fields at insert; verify defaults and explicit options, then document the image-only rollout.

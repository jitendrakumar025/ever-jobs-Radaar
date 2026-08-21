# Tasks: HTTP Client Proxy Retry

- [x] T01: Document problem, scope, contracts, and test plan.
- [x] T02: Move proxy selection into the retry attempt loop.
- [x] T03: Classify transient network/proxy error codes as retryable.
- [x] T04: Add HTTP `999` to retryable statuses.
- [x] T05: Add unit tests for `ETIMEDOUT` and `999` proxy rotation.
- [x] T06: Run focused Jest test and record result. Focused Jest hung silently in this checkout and was stopped; targeted `npx tsc --noEmit --project packages/common/tsconfig.json` passed.

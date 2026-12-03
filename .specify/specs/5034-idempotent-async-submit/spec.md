# Spec 5034: Idempotent async search submit

| Field | Value |
| --- | --- |
| Spec ID | 5034 |
| Slug | idempotent-async-submit |
| Status | implemented |
| Owner | agent |
| Created | 2026-11-10 |
| Last updated | 2026-11-10 |

## Problem
On 2026-11-10 the Ritwiz `aca-scrape-cycle` job failed with "10 scrape searches failed or await recovery": every one was "ever-jobs search submit failed: The operation was aborted due to timeout".

The production records show what happened:
- The 10 were always the first 10 companies in the Backend's `config/companies.json`, every cycle since the deploy on 2026-11-09.
- The Backend gave up at 06:30:49 (its 30-second submit timeout). ever-jobs recorded those same 10 requests at 06:30:52, ran them and finished each within seconds.
- ever-jobs scales to zero between cycles. Its ingress held the first requests through a cold start of about 33 seconds, then delivered them after the client had gone.
- The Backend never learned the job ids, so it never collected or acknowledged the results. 66 such results built up, alongside 26 older unacknowledged ones (92 in all, 292 MB). Results never expire by design.
- A retry of the same execution does not resubmit an unknown submission, so those 10 companies were not scraped at all after the deploy.

Without an idempotent submit, the client could not safely retry: a retry after a lost response would start a second search.

## Scope / contracts
- `POST /api/jobs/search/submit` accepts an optional `Idempotency-Key` header, 8–128 characters of `A–Z a–z 0–9 . _ : -`; anything else is a 400.
- The key becomes the search id (`EverJobsAsyncSearch._id`). Creating the same key again returns that id without a second search, whatever state it is in.
- `IAsyncSearchStore.create(request, key?)`; without a key the id stays a random UUID.

### Ritwiz Backend
- Each submission saves `submitKey` (`ritwiz-<uuid>`) on its `ScrapeSearch` before the request is sent.
- `EverJobsClient.submit(input, key)` retries timeouts, connection errors and HTTP 408/425/429/5xx three more times, after 5, 15 and 30 seconds, under the same key. Without a key it does not retry.
- A `submitting` or `submission_unknown` search with a saved key is resent under that key in the same execution, then polled as usual.
- Searches saved without a key keep the old rule: no resend in the same execution. A later execution always submits with a new key.

## Rollout
Deploy ever-jobs first. An older ever-jobs ignores the header, so each Backend retry would start another search.

## Out of scope
- Keeping ever-jobs warm (minimum replicas 1). That would remove the cold start, at a cost; the retry makes it unnecessary for correctness.
- Removing the 92 orphaned results, a production delete that needs the owner's go-ahead. Acknowledging each one through `POST /api/jobs/search/submit/:jobId/ack` deletes only that search's stored result.

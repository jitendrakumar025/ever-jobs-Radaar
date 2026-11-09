# Spec 5024: HTTP Client Proxy Retry

| Field | Value |
| --- | --- |
| Spec ID | 5024 |
| Slug | http-client-proxy-retry |
| Status | implemented |
| Owner | agent |
| Created | 2026-07-11 |
| Last updated | 2026-11-09 |

## Problem Statement

LinkedIn searches with `linkedinFetchDescription: true` can fail before reaching LinkedIn when the first configured proxy is down or unreachable. The shared `HttpClient` currently retries only selected HTTP status responses and chooses the proxy before the retry loop, so a transient proxy/network failure such as `ETIMEDOUT` aborts the whole source scrape and returns zero jobs.

## Scope

- Update `@ever-jobs/common` `HttpClient` retry behavior for transient network/proxy errors.
- Rotate to the next configured proxy for each retry attempt.
- Preserve existing retry limits, backoff settings, timeout settings, and proxy URL formats.
- Treat LinkedIn-style HTTP `999` as retryable so a blocked proxy can rotate.

## Non-Goals

- No provider-specific proxy validation endpoint.
- No background proxy health pool.
- No LinkedIn browser automation or cookie/session handling.
- No API response contract change.

## Contracts

- `HttpClientOptions.proxies` remains `string[]`.
- `retries` remains the maximum number of retries after the initial attempt.
- HTTP status codes `500`, `502`, `503`, `504`, `429`, and `999` are retryable.
- Network error codes `ECONNRESET`, `ECONNREFUSED`, `ETIMEDOUT`, `ECONNABORTED`, `EAI_AGAIN`, and `ENOTFOUND` are retryable.
- After retries are exhausted, the last error is thrown unchanged.

## Test Plan

- Unit-test that `ETIMEDOUT` retries and rotates from proxy A to proxy B.
- Unit-test that HTTP `999` retries and rotates proxy agents, including SOCKS.
- Run the focused common HTTP-client test.

# Plan: HTTP Client Proxy Retry

| Field | Value |
| --- | --- |
| Spec ID | 5024 |
| Slug | http-client-proxy-retry |
| Status | implemented |
| Owner | agent |
| Created | 2026-07-11 |
| Last updated | 2026-11-09 |

## Phases

1. Add Spec Kit artefacts for the shared HTTP-client behavior.
2. Patch `packages/common/src/http/http-client.ts`.
3. Add focused Jest coverage under `packages/common/__tests__/`.
4. Run the focused test.

## Packages Touched

- `packages/common`
- `.specify/specs/5024-http-client-proxy-retry`
- `docs/index.md`
- `docs/log.md`

## Risks

- Retrying HTTP `999` globally is intentionally broad but bounded by existing retry limits. It improves LinkedIn behavior without adding LinkedIn-only branching to the shared client.
- Rotating proxy per attempt changes existing status-code retry behavior from same-proxy retry to next-proxy retry. That matches the proxy-rotation contract for scraping workloads.

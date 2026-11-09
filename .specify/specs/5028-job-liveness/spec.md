# Spec 5028: Verified job liveness (replace time-based staleness)

## Problem
The Ritwiz pipeline marked a job `stale` purely because no scrape had seen it for N days (prod: 30 for search boards, 2 for ATS), with no check of the job itself.
- **Live jobs got staled.** A board query fetches only the top 30 results per site, so a live job can simply drop out of that window.
- **Closed jobs stayed `active` for up to 30 days** and kept being matched to candidates.

## Scope
**ever-jobs:**
- `IScraper.checkLiveness?(LivenessJobRef)`, an optional, definitive check through the source's own API. Implemented for Greenhouse, Lever, Ashby and SmartRecruiters (job-by-id: 200 = open, 404/410 = gone, verified live).
- Shared `checkAtsJobResource` helper; new codes `ats_listed` and `ats_not_found`.
- `POST /api/liveness/check` (`LivenessController`):
  - max 200 jobs per call, 8 checked concurrently;
  - uses the source check when available, otherwise the generic `ILivenessChecker` (liveness-http);
  - keeps input order; each result is `{ result, code, httpStatus, checkedAt, method }`.
- `JobPostDto.validThrough`, filled by:
  - himalayas `expiryDate`;
  - startup.jobs JSON-LD `validThrough`;
  - SuccessFactors microdata `validThrough`;
  - Oracle `PostingEndDate`.

**Ritwiz Backend** (uses the JobPost fields the owner added to the main Prisma schema on 2026-11-07):
- **`upsertJob`:**
  - looks up by the indexed `source_keys` ("site:sourceJobId") first, then the canonical id;
  - writes `source_keys`, `valid_through` and `companySlug` (on the Json source observation, for Tier A);
  - every sighting revives the job, clears closure fields and restarts the check schedule.
- **`runLivenessVerification`**, run in each scrape cycle (even when some searches failed):
  1. **Expiry sweep:** `valid_through` in the past → `closed / source_expired`.
  2. **Due jobs:** `status=active` and `liveness_next_check_at ≤ now`, up to `LIVENESS_BUDGET_PER_RUN`.
  3. **Pick the observation to check:** an ATS one with a tenant slug first, then any source not marked unverifiable.
  4. **Call ever-jobs** in chunks of 100 and apply the policy. Writes are conditional on `last_seen_at`, so a concurrent sighting wins.
- **Policy:**

  | Situation | Next check / outcome |
  |---|---|
  | ATS source, after a sighting | check +1d, then every 2d while active |
  | Board source, after a sighting | check +3, +7, +14, +21 days after last seen, then weekly |
  | Definitive expired (`ats_not_found`, `http_gone`) | closed immediately |
  | Heuristic expired (`expired_text`, `insufficient_content`, `expired_url`) | closed on the 2nd consecutive hit |
  | Uncertain | retry after 1d, 2d, 4d, then every 7d; never closes; `stale` only after ≥3 attempts and ≥30 days unseen |
  | Unverifiable source | `stale` after 30 days unseen |

- The legacy time-based reaper runs only when `LIVENESS_ENABLED=false`.

## Non-goals
- Site-specific rules for naukri (job API), internshala (a false-positive "expired" text) and linkedin (always reads "active"). These stay on the generic checker, where heuristic results need two hits and uncertain results never close.
- Checking blocked sources by evading bot protection.
- The "absent from a full ATS board scrape → check now" trigger. ATS jobs are checked one day after their last sighting anyway.

## Test plan
- ever-jobs:
  - `ats-liveness.spec.ts` (HTTP status → verdict mapping);
  - `liveness-check.spec.ts` (URL construction for each source check, null fallbacks, controller routing/fallback/order);
  - `validThrough` assertions for SuccessFactors and himalayas.
- Live: all four ATS checks return `active` for a real open job and `expired / ats_not_found` for an unknown id.
- Backend `liveness.test.cjs`:
  - schedule maths, every decision branch;
  - `pickObservation`;
  - a full verify run with a fake DB (expiry sweep, ATS 404 close, board reschedule, unverifiable wait, failed chunk counted as uncertain, concurrent re-sighting wins);
  - `scrape-quality.test.cjs` updated for `source_keys`;
  - full suite (113) passes, plus typecheck and build.

# Spec 5037 tasks

- [x] T1 `greenhouseApplyUrl`, `embeddedAtsJob`, `boardSlugGuesses`, `EmbeddedAtsUrlResolver` in `packages/common/src/utils/ats-url-resolver.ts`, with unit tests.
- [x] T2 `mayBeInLocation` + `INDIA_LOCATION_RE` in `packages/common/src/utils/location-parser.ts`, with unit tests.
- [x] T3 Greenhouse: `jobUrlDirect` = application page for embedded boards; location pre-filter before the cap; unit tests.
- [x] T4 Lever, Ashby: location pre-filter before the cap (existing specs still pass).
- [x] T5 Indeed: resolve embedded Greenhouse/Ashby `viewJobUrl`s (type-checked; no Indeed unit spec exists).
- [x] T6 Live read-only check of seeded and candidate boards through Ritwiz intake (before/after).
- [ ] T7 Deploy (owner), then compare Ritwiz JobPost apply-URL platform counts with the 2026-11-19 baseline.
- [x] T8 Workday: registry 90 → 199 tenants seen with 3+ active India jobs in Ritwiz JobPost links (2026-11-19); Ritwiz raised the sweep budget 300 → 1,000.
- [ ] T9 After deploy: watch `Workday India sweep: 199 tenants {…}` (ok vs error) and the `at offset` lines. If HTTP 429 grows, lower the Ritwiz budget (1,000) first.
- [x] T10 Workday rotation: newest jobs plus a moving window over older ones (`planWorkdaySweep`), 429 retry on probes, probe concurrency 8 → 4; unit tests.
- [x] T11 Wellfound: plain-HTTP location pages with page rotation, stale skip and block stop; new unit spec; live check.
- [x] T12 YC: location and role pages for a location search; new unit spec; live check.

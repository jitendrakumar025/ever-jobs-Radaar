# Local scraper health check — ATS + company pages

**Date:** 2026-11-06
**Branch:** `feat/ycombinator-instahyre-scrapers`, with the uncommitted Spec 5026 changes
**Method:** we booted the real `AppModule` in an isolated test harness, then ran three passes.
- **Isolation:** the async store was in-memory, the Mongo URI pointed at a dead port, the job store was memory, and cache and auth were off. Nothing touched prod.
- **Pass A:** the Backend's exact request path (`POST /api/jobs/search/submit` + poll).
- **Pass B:** every one of the 176 ATS plugins with candidate slugs.
- **Pass C:** every one of the 1,522 company plugins.
- **Raw comparison:** for priority ATS, a raw fetch of the ATS's own public endpoint against our plugin, on the same real tenant. Tenants came from JobPost data or are well-known.

## A. Greenhouse / Tier A (Backend path) — WORKING

| Seed | Result |
|---|---|
| stripe @ greenhouse | done, 150 jobs (all with description, company, date) |
| airbnb @ greenhouse | done, 174 jobs |
| spotify @ lever | done, 77 jobs |
| spotify @ greenhouse, netflix @ lever, shopify @ greenhouse | done, 0 jobs (wrong slugs, not errors) |

**Prod root cause:** since 2026-10-17, prod ever-jobs received 118 async searches from the Backend, and **none had a `companySlug`**. `ScrapeSearch` holds only the board query. So the Backend is not sending Tier A requests, which points to `ENABLE_TIER_A_SCRAPING=false` on the scrape-cycle job. Also check `EVER_JOBS_DISABLED_SOURCES` on prod ever-jobs.

## B. ATS plugins — raw endpoint vs plugin (definitive)

| ATS | Tenant | Raw endpoint | Plugin | Verdict |
|---|---|---|---|---|
| Greenhouse | stripe, airbnb | ✓ | 150 / 174 | ✅ working |
| Lever | spotify, palantir | ✓ | 77 / 20 | ✅ working |
| Ashby | openai | ✓ | 20 | ✅ working |
| Workday | crowdstrike:5:crowdstrikecareers, intel | ✓ | 10 / 20 | ✅ working |
| SmartRecruiters | BoschGroup | ✓ | 10 | ✅ working, but descriptions are empty (list-only) |
| BambooHR | pvhgroupinc | ✓ | 10 | ✅ working |
| Recruitee | tether, greatminds | 228 / 25 | 10 / 10 | ✅ working |
| Workable | getellipsis, phillips-corporation | 2 / 54 | 2 / 10 | ✅ working |
| Breezy | zero-hash | 27 | 10 | ✅ working |
| Paylocity | e1e0b11b-… | ✓ | 5 | ✅ working |
| JazzHR | wevote | ✓ | 10 | ✅ working, but descriptions are empty |
| Eightfold | symetra | 10 | 10 | ✅ working, but descriptions are empty |
| Personio | personio-gmbh | ✓ | 3 | ✅ working |
| Rippling | boom-supersonic | ✓ | 20 | ✅ working |
| Avature / Gem / Manatal / Oracle / WorkAtAStartup | (sweep) | — | >0 | ✅ working |
| **Teamtailor** | bunnynet | 7 jobs | **0** (plugin API → HTTP 404) | ❌ broken |
| **iCIMS** | careers-ccr | 25 jobs | **0** (gateway 404, Playwright selectors stale) | ❌ broken |
| **Jobvite** | nutanix | 134 jobs | **0** (silent) | ❌ broken |
| **ADP (WFN)** | cid 7f4d718d-… | 20 requisitions in JSON | **0** (silent) | ❌ broken |
| **Phenom** | boeing | 15 job links | **0** (`/api/jobs` returns HTML) | ❌ broken |
| **Join.com** | awork | page OK | **0** (job API → HTTP 422) | ❌ broken |
| **Dover** | dover | page OK | **0** (careers API → HTTP 404) | ❌ likely broken |
| Taleo / SuccessFactors | directory slugs | DNS ENOTFOUND | 0 | ❓ the directory slugs are dead; we need real tenants |
| Factorial | tendencys | 404 (tenant gone) | 0 | ❓ we need a real tenant |

**Not verified:** no real tenant was found for UKG, Dayforce, Paycom, Paycor, Zoho Recruit, Pinpoint, Keka, CareerPlug, ApplicantPro, iSolved, Hireology, Trakstar, HiringThing, TalentReef, Apploi and Cornerstone.

In the 176-plugin sweep, 129 ATS returned 0 jobs. **119 of those used unit-test fixture slugs**, which are often not real tenants, so a zero there is inconclusive. Of those 119, 45 logged 403/404, 20 logged DNS failures, and 24 returned 0 silently.

## C. Company-page plugins — mostly WORKING

- **OK:** 1,390 of 1,522 return jobs. In 1,172 of those, at least half the jobs have a description over 300 chars.
- **0 jobs, HTTP 403/404 (68):** includes google_careers, netflix, uber, tesla, doordash, robinhood, plaid, postman, deepmind. These are endpoints that moved or are blocked.
- **0 jobs, silent (61):** includes ibm, boeing, webflow, confluent, surveymonkey, nubank, aircall. The boards may be empty, or the parser may be stale.
- **Errors:** meta and tiktok (2). zoom fails DNS (1).

## Implications for Ritwiz
- **Tier A** (Greenhouse/Lever/Ashby seeds) is safe to re-enable: all three ATS work end to end.
- **ATS from the screenshot list that need fixes before they can be seeded:** Teamtailor, iCIMS, Jobvite, ADP, Phenom, Join and Dover.
- **SmartRecruiters, JazzHR and Eightfold** return jobs without descriptions, so they need a detail fetch.

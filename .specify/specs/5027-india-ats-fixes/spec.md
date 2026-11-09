# Spec 5027: India-priority ATS fixes (SmartRecruiters, SuccessFactors, Zoho Recruit, Keka, Taleo/Oracle) + himalayas country search

## Problem
A local health check on 2026-11-06 (`docs/analysis/2026-11-06-scraper-health-local.md`) and live probes against real tenants showed that the five ATS the owner prioritised for India were broken or degraded. himalayas (62% of the Ritwiz corpus) ignored `location=India`.

| Plugin | Root cause (verified live) |
|---|---|
| SmartRecruiters | List endpoint has no `jobAd`, so descriptions were always empty. `jobUrl` was the API URL (`api.smartrecruiters.com/...`). No country filter. |
| SuccessFactors | Built `{company}.successfactors.com` (no such host, DNS ENOTFOUND) and an OData API that needs auth. Real public boards are Career Site Builder sites on the customer's own host. |
| Zoho Recruit | The `<input id="jobs">` regex spanned from the first hidden input on the page into the jobs input. JSON.parse failed and every real tenant returned 0. `.in` tenants were unreachable. Company name came from the subdomain, which Zoho lets any account claim (infosys.zohorecruit.in is a demo account). |
| Keka | Feed paths `/k/careers/api/mwf/careers/jobs` etc. 404 on every tenant. The live app uses `careers/api/embedjobs/default/active/{orgId}`. |
| Taleo | Request lacked the `portal` id and session cookie and used an outdated body, so HTTP 400 "An Error Occurred in TEE". No descriptions. |
| Oracle | No descriptions. Job URL `/careers/job/{id}` redirects to the 404 page. Company name taken from the subdomain code ("Eeho"). |
| himalayas | Browse feed only; `location` ignored, so 3% of stored jobs were India-eligible. |

## Scope / contracts
- **SmartRecruiters:**
  - list → per-posting detail (`/postings/{id}`) in `Promise.allSettled` batches of 5;
  - `jobUrl = postingUrl`, `applyUrl` set;
  - `&country=<iso2>` only when `input.location` names a country. The DTO default `country=USA` is never used.
- **SuccessFactors:**
  - a host/URL `companySlug` (e.g. `jobs.cargill.com`) selects the CSB path: `/search/?q=&locationsearch=&startrow=` (25/page, tile and table templates) → job page `span.jobdescription`;
  - company, date and address come from `itemprop` microdata;
  - the legacy `instance:companyId` path is unchanged.
- **Zoho Recruit:**
  - per-tag `<input>` scan;
  - full `*.zohorecruit.{com,in,eu,…}` host accepted as slug;
  - company from `<title>Jobs at {Name}</title>` (generic "Careers" ignored);
  - "(Sample)" demo openings dropped.
- **Keka:**
  - `/careers/` shell → org id → `embedjobs/default/active/{orgId}` + `organization/default/careerportalinfo` (name, website → `companyUrl`);
  - legacy paths kept as a fallback;
  - no per-job detail fetch when the feed has HTML.
- **Taleo:**
  - `jobsearch.ftl` (portal id + cookies) → REST `searchjobs?lang=en&portal=` with the current body;
  - columns mapped (title, `locationsColumns`, date column);
  - description from `jobdetail.ftl` `initialHistory` (tolerant of a literal `%`);
  - a section without a portal id returns [] without posting.
- **Oracle:**
  - detail endpoint `recruitingCEJobRequisitionDetails` (`finder=ById`) for the description sections;
  - URL `/hcmUI/CandidateExperience/en/sites/{site}/job/{id}`;
  - company `EmployerName ?? LegalEmployer ?? <site page title>`.
- **himalayas:** a country `location` → `/jobs/api/search?country=&page=[&q=]`. Otherwise the browse feed, unchanged.

## Non-goals
- Darwinbox and PeopleStrong are not fixed. Their job lists sit behind Cloudflare bot protection and Turnstile, and evading that is out of bounds; they need an official feed.
- No work on the US/EU ATS deprioritised in `docs/analysis/2026-11-06-india-relevance.md`.
- No change to the Backend search-board list (owner decision).

## Test plan
- Fixture-based unit tests built from trimmed real responses captured 2026-11-06: Bosch (SR), Cargill (SF), Kissflow/Infosys/Airtel `.in` (Zoho), Cars24 (Keka), Hyatt (Taleo).
- The Zoho fixture keeps all four hidden inputs. The old parser fails it and the new one passes.
- Live verification on real tenants:
  - SR Bosch India 8/8 with descriptions;
  - SF Cargill India 8/8;
  - Zoho Kissflow 1/1;
  - Keka Cars24 6/6 and Signzy 8/8;
  - Taleo Hyatt 8 (5 with descriptions) and Schneider 8/8 with descriptions;
  - Oracle 8/8 with company "Oracle".
- Backend typecheck, build and the full node:test suite.

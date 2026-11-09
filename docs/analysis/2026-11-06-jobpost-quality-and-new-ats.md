# JobPost Data Quality Audit + New ATS Gap List

**Date:** 2026-11-06
**Scope:** the `wize.JobPost` collection (83,282 docs, read-only) and the ATS screenshot list compared with `packages/plugins/`.
**Method:** Mongo aggregations run by a one-off script that loads `ASYNC_SEARCH_MONGODB_URI`/`_DB` via dotenv. The script never printed `.env` and did not touch any other collection, apart from a key/status peek at `EverJobsAsyncSearch`.

---

## Part A — New ATS to add

We checked 58 tiles from the screenshots. **46 are already covered.** Two scroll gaps were not captured: the row between screenshots 2 and 3 and the row between screenshots 4 and 5. Please send those so the list is complete.

### A1. Missing entirely (new plugins)

| # | ATS | Company careers page pattern (verify before building) | Likely fetch strategy | Priority |
|---|-----|------------------------------------------------------|-----------------------|----------|
| 1 | **Gusto Recruiting** | `https://jobs.gusto.com/boards/{slug}-{uuid}` → postings `jobs.gusto.com/postings/{slug}-{uuid}` | Board HTML / embedded JSON | High (big SMB footprint in the US) |
| 2 | **Paradox (Olivia)** | Tenant career sites, often `{company}.paradox.ai` or `careers.{company}.com` running a Paradox widget | Per-tenant JSON API behind the widget | High (hourly/retail: McDonald's, Chipotle, etc.) |
| 3 | **PeopleMatter** (Snagajob) | `https://{company}.peoplematter.jobs/` | HTML list + detail | Medium (restaurants/hospitality) |
| 4 | **AppOne** | `https://{company}.appone.com/` / `appone.com/MainInfoReq.asp?R_ID={id}` | HTML (ASP) | Medium |
| 5 | **HRMDirect** | `https://{company}.hrmdirect.com/employment/job-openings.php` | HTML table | Medium |
| 6 | **TTC Portals** | `https://{company}.ttcportals.com/jobs` | HTML / search JSON | Medium (US gov/healthcare) |
| 7 | **WizeHire** | `https://hiring.wizehire.com/{company}` style pages | HTML / Next.js data | Medium |
| 8 | **Betterteam** | `https://{company}.betterteam.com/` | HTML + JSON-LD | Low–Medium |
| 9 | **HireClick** | `https://{company}.hireclick.com/` (unverified) | HTML | Low |
| 10 | **IdealTraits** | `https://{company}.idealtraits.com/` (unverified) | HTML | Low |

### A2. Existing plugin only covers one variant

| ATS tile | Current plugin | What's missing |
|----------|----------------|----------------|
| **ADP Recruiting** | `source-ats-adp` only hits `workforcenow.adp.com` (WFN) | ADP Recruiting Management: `recruiting.adp.com/srccar/public/RTI.home?c={clientId}&d=ExternalCareerSite` and `myjobs.adp.com/{company}/cx`. These are separate APIs. |
| **Taleo** vs **Taleo Enterprise** | `source-ats-taleo` only hits `{company}.taleo.net/careersection/...` (Enterprise) | Taleo Business Edition: `chp.tbe.taleo.net/chp0X/ats/careers/v2/searchResults?org={ORG}&cws={n}` |

### A3. Already covered (no action)

Greenhouse, Workday, Wellfound (board), Indeed (board), Lever, Ashby, Rippling, iCIMS, BrassRing, BambooHR, Workable, JazzHR, Jobvite, BreezyHR, Oracle Recruiting, Paylocity, SmartRecruiters, UKG/UltiPro, Zoho Recruit, ADP (WFN), Dover, Gem, SuccessFactors, Recruitee, Pinpoint, Teamtailor, Polymer, Phenom, Dayforce, Join, CareerPlug, Paycor, Paycom, TalentReef, Hireology, Eightfold, HiringThing, iSolved, ApplicantPro, Workstream, Cornerstone, Avature, Tesla, Trakstar, Taleo Enterprise, Apploi, Personio, Factorial, Meta Careers, Work at a Startup, Amazon Jobs, Manatal, Keka.

### A4. Company slugs found in JobPost (seed for `COMPANY_SLUG_DIRECTORY.md`)

These ATS tenants turned up in apply URLs and descriptions of aggregator jobs. Their direct scrapers never saw them.

- **ashby:** artie, salespatriot, charge-robotics, supabase, lago, litellm, workweave
- **lever:** caseware, postera, apryse, weloglobal
- **greenhouse:** givecampus, anthropic, piramidalinc
- **icims:** careers-ccr, mheducation, internal-careers-rivian
- **bamboohr:** pvhgroupinc, embeddedinsurance, globalinitiative
- **workable:** phillips-corporation, getellipsis
- **recruitee:** tether, greatminds · **breezy:** zero-hash · **jazzhr:** wevote · **teamtailor:** bunnynet · **rippling:** center-for-food-safety · **workday:** crowdstrike

`COMPANY_SLUG_DIRECTORY.md` still says "all 41 ATS scrapers run concurrently". There are now ~170 `source-ats-*` plugins, so that line is out of date.

---

## Part B — What the JobPost data says

### B0. Corpus shape

- **Only 23 sources have ever written to JobPost**, out of ~1,700 plugins (~170 ATS, ~110 boards, 1,521 company).
- **Greenhouse is the only ATS source (359 docs). It stopped on 2026-07-27.** Glassdoor stopped 2026-07-30, and so did functionalworks. All three are 0% active.
- No Lever, Ashby, Workday, SmartRecruiters or other ATS data exists at all. No Indeed or Wellfound either.
- **himalayas is 62% of the corpus** (51,262). It is followed by startupjobs at 8.6k, naukri at 6.6k and joinrise at 5.4k.
- Status: active 47,692 · stale 26,874 · closed 8,706 · expired 10.

### B1. Per-source defect matrix (% of that source's docs)

| source | n | no desc | desc <300ch | HTML desc | no location | posted_at = first_seen (faked) | active but unseen >14d | same sourceJobId in >1 doc |
|---|---|---|---|---|---|---|---|---|
| himalayas | 51,262 | 0 | 0 | 0 | 3 | 0 | **24** | **150 groups** |
| startupjobs | 8,575 | 0 | **100** | 0 | 1 | 0 | 16 | – |
| naukri | 6,583 | 0 | 37 | **86** | 0 | 1 | **25** | **127 groups** |
| joinrise | 5,425 | **99** | 1 | 0 | 0 | 0 | 0 | – |
| linkedin | 2,733 | 0 | 10 | 0 | 0 | 0 | 11 (18% posted >60d ago) | – |
| devopsjobs | 1,611 | 0 | 0 | 0 | 0 | 0 | 14 | – |
| weworkremotely | 1,376 | 0 | 0 | **100** | 0 | 0 | 22 | – |
| internshala | 1,053 | 0 | 33 | 0 | 0 | **98** | 17 | – |
| cryptojobslist | 870 | 0 | 0 | 0 | 8 | **100** | **34** | – |
| remoteok | 843 | 0 | 1 | 1 | 16 | 0 | 4 | – |
| undpjobs | 635 | 0 | **100** | **100** | **100** | **89** | 17 | **635 invalid URLs** |
| powertofly | 572 | 0 | **100** | 0 | 5 | 0 | 17 | – |
| cryptocurrencyjobs | 222 | 0 | **100** | 0 | **100** | 0 | 8 | – |
| coroflot | 151 | 0 | **100** | 0 | **100** | 0 | 13 | – |
| ycombinator | 135 | 0 | 3 | 0 | 0 | **90** | 10 | – |
| greenjobsboard | 129 | 0 | 0 | 0 | **100** | 0 | 16 | – |
| workingnomads | 125 | 0 | 0 | 0 | 0 | 0 | 18 | **58 groups** |
| hackernews | 94 | **95** | 1 | 0 | **100** | 0 | 9 | – |

Fields broken across the whole corpus:
- **`role_type`:** 83,252 `fulltime` and 30 `intern`. In effect it is never set.
- **`company_domain`:** 100% empty for every source except naukri, linkedin and ycombinator.
- **Salary:** `salary_parsed` is null for 55–100% of each source.

---

## Part C — Fix list for a robust scraper (prioritised)

### P0 — correctness / coverage

1. **Get ATS and direct sources into the pipeline.** Whatever writes JobPost (outside this repo) only schedules 23 aggregator sources, and the Greenhouse run died on 2026-07-27. We need:
   - a company → ATS registry: `COMPANY_SLUG_DIRECTORY` plus the A4 slugs plus the `Company` collection;
   - scheduled `companySlug` runs per ATS;
   - an alert when a source writes 0 rows for more than 24h. That would have caught the Greenhouse and Glassdoor outages within a day instead of 3 months later.
2. **`jobType` is not emitted by most scrapers**, so the consumer defaults to `fulltime`. himalayas, naukri, startupjobs, joinrise, hackernews, undp and cryptojobslist don't set it. Internshala doesn't set it on output either, so internships are stored as full-time. Fix in two layers:
   - per-source mapping where the payload has it (himalayas `employmentType`, naukri `jobType`, internshala → `internship`);
   - a shared normaliser that infers it from title and description keywords ("Intern", "Contract", "Part-time", "Freelance").
3. **Stable identity.** The same `site + sourceJobId` sits in more than one JobPost doc: 150 himalayas groups, 127 naukri, 58 workingnomads. The canonical id must be keyed on `(site, sourceJobId)` first and content-hash second. Otherwise every description edit forks a new job.
4. **Expiry / liveness.** 24–34% of "active" jobs on the big sources haven't been seen for more than 14 days. We need two things:
   - mark a job stale when its source re-ran successfully and the job was missing;
   - run the existing `liveness-http` plugin on the backlog (linkedin: 18% of active jobs were posted more than 60 days ago).
5. **Descriptions are missing or truncated.**
   - joinrise is 99% empty and hackernews 95% empty.
   - startupjobs, undp, powertofly, cryptocurrencyjobs and coroflot are 100% under 300 chars, because we store the RSS or list snippet.
   - Add a bounded-concurrency detail fetch (use `Promise.allSettled` per the house rule).
   - When the fetch fails, set an explicit `descriptionIsSnippet` flag rather than passing the snippet off as the full description.

### P1 — field hygiene (put it in one shared `JobPostNormalizer` so every plugin gets it)

6. **HTML-entity decoding.** All 635 undp `external_url`s are invalid (`https&#x3a;&#x2f;&#x2f;estm.fa...oraclecloud...`). undp titles contain `&#xed;` and devopsjobs/remoteok contain `&amp;`. remoteok also has mojibake company names (`æ·±å³...`). The fix is to decode entities and repair encoding once, centrally. `undpjobs.service.ts` `extractTag()` returns raw RSS text.
7. **Fake `posted_at`.**
   - internshala (98%), cryptojobslist (100%), undp (89%) and ycombinator (90%) stamp `posted_at` with the time we first saw the job.
   - Parse relative dates ("3 days ago", "Posted today") and the RSS `pubDate`.
   - If there is no date, emit `null` rather than now, so freshness ranking isn't lying.
8. **Description format consistency.** naukri (86%), wwr (100%) and undp (100%) store HTML; everyone else stores text. Honour `descriptionFormat` in every plugin, or always store both `descriptionHtml` and `descriptionText`.
9. **Company name validation.** Reject or repair:
   - placeholders: `"name"` ×207 (himalayas), `Company`, `Confidential`, `Private`, `NA`;
   - email addresses (greenjobsboard: `kady@adclub.com`);
   - URLs (wwr, devopsjobs: `https://north.io/en/`);
   - taglines (startupjobs: "We hire smart people with unique superpowers…").

   Keep `Foo.com` names; those are legitimate.
10. **Location.**
    - undp, cryptocurrencyjobs, coroflot, greenjobsboard and hackernews are 100% empty, and 1,633 docs say "No location specified".
    - In most of these the location is inside the title: "… - Tegucigalpa, Honduras", "(Remote - Texas)", "in Athens, Greece". Extract it from the title, then strip it from the title.
    - Normalise "Anywhere in the World", "Remote" and "USA Only" into `isRemote` plus a country list.
11. **Title cleaning per source.**
    - hackernews: "Infracost (YC W21) Is Hiring a Marketing Lead…"
    - cryptocurrencyjobs / yc: "Role at Company"
    - coroflot: "Company is seeking a Role -- Hybrid in City"
    - naukri: "Walk-In Drive | Role | City | Date"
    - ALL-CAPS titles → title-case.
12. **Company domain (100% empty).** Derive it from, in order:
    - the source payload (himalayas/remoteok carry a company URL or logo domain);
    - the apply URL host;
    - the ATS slug → domain registry.

    This field is also the join key for "company page" grouping and for cross-source dedup.
13. **Capture the original apply URL.** Fewer than 100 of the 83k jobs reference the underlying ATS. Aggregators (himalayas `applicationLink`, startup.jobs redirect, joinrise) hide it. Storing the resolved apply URL:
    - enables dedup against direct ATS scrapes;
    - auto-discovers ATS tenants for the A1/A2 plugins;
    - gives users a better apply target.

### P2 — quality signals

14. **Intermediary/staffing reposts:** Jobgether 577, Lifelancer 557, mercor 735, micro1 315, TheHiveCareers 255, Bright Vision Technologies 407. Score them via `legitimacy-detector` and down-rank them against the original employer posting.
15. **Source concentration.** himalayas is 62%, so a single upstream change could halve the corpus. Bringing ATS sources online (P0-1) is the main mitigation.
16. **Salary.** `salary_parsed` is mostly null. Several sources (himalayas, linkedin, ycombinator) return structured min/max/currency that should be mapped before falling back to LLM enrichment.

---

## Part D — Config notes (`.env` was not read; changes are for the owner)

- `ASYNC_SEARCH_MONGODB_DB` currently points at **`wize`**, the main app database (Users, OTP, Accounts…). The async-search store writes `EverJobsAsyncSearch` and GridFS `everJobsAsyncResults.*` there. **Recommendation:** use a dedicated database, e.g. `ASYNC_SEARCH_MONGODB_DB=ever_jobs_async`, and ideally a separate Mongo user with access only to that DB.
- None of the fixes above need new env variables yet. Detail-fetch concurrency (P0-5) may later want something like `DETAIL_FETCH_CONCURRENCY`. It will be proposed when implemented.

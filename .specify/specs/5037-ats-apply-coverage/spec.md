# Spec 5037: India job coverage (Auto-Apply ATS links, Workday rotation, startup boards)

| Field | Value |
| --- | --- |
| Spec ID | 5037 |
| Slug | ats-apply-coverage |
| Status | implemented (not deployed) |
| Owner | agent |
| Created | 2026-11-19 |
| Last updated | 2026-11-19 |

## Problem
wiZe Auto-Apply submits only when a job's apply URL is on a supported ATS host (Greenhouse, Lever, Ashby,
Workable, Google Forms, Workday, iCIMS, Taleo, Oracle Recruiting). Ritwiz stores the apply URL from
`jobUrlDirect ?? jobUrl`. Findings on 2026-11-19 (public board APIs, read-only):

- **Embedded Greenhouse boards.** Greenhouse's `absolute_url` is the company's own page with `?gh_jid=`
  when the board is embedded (Stripe 780/780 jobs, Okta 365/365, Databricks 905/905, MongoDB 403/403,
  Airbnb, PubMatic, Druva, Observe.AI). Auto-Apply refuses those hosts. The hosted job page
  (`job-boards.greenhouse.io/{board}/jobs/{id}`) redirects (302) to the same company page. Only
  `job-boards.greenhouse.io/embed/job_app?for={board}&token={id}` returns 200 with the application form;
  a closed job redirects to `…&error=true`. Without `for=` it is 404, so the board must be known.
- **The `resultsWanted` cap cuts India jobs.** Greenhouse, Lever and Ashby return a company's whole board
  in one response; the plugins keep the first `resultsWanted` (Ritwiz: 200). Stripe: the first 200 held
  18 India-or-remote jobs; the board has 51.
- **LinkedIn** no longer shows the offsite apply URL to guests (sign-in modal; no `code#applyUrl`), so no
  direct ATS link can come from LinkedIn guest pages.
- **Indeed** `recruit.viewJobUrl` is the employer link; embedded `?gh_jid=`/`?ashby_jid=` links there
  are refused by Auto-Apply too.

## Scope / contracts
1. `@ever-jobs/common`:
   - `greenhouseApplyUrl(board, jobId)`: the embed application page URL.
   - `embeddedAtsJob(url)`: `{ ats: 'greenhouse' | 'ashby', jobId, host }` for `?gh_jid=` / `?ashby_jid=`
     links off the ATS's own domain, else null.
   - `boardSlugGuesses(host)`: up to three slug guesses from a careers host.
   - `EmbeddedAtsUrlResolver(probe)`: `resolve(url)` returns the ATS job URL when a guess is confirmed by
     the ATS's public API (Greenhouse `boards-api …/boards/{b}/jobs/{id}` = 200 with that id; Ashby
     `posting-api/job-board/{org}` lists that id), else the input unchanged. One board lookup per host
     per resolver; never throws.
   - `mayBeInLocation(location, requested, isRemote)` and `INDIA_LOCATION_RE`: generous country
     pre-filter. It keeps no-location jobs and remote jobs that name no other region. It drops jobs
     naming another place, and remote jobs with an upper-case US state code ("Remote - TX"; "IN" is
     left out, since it is also India's code).
2. `source-ats-greenhouse`: `jobUrlDirect = greenhouseApplyUrl(slug, id)` when `absolute_url` is not on
   greenhouse.io; `jobUrl` keeps `absolute_url`. With `input.location`, jobs are pre-filtered before the
   `resultsWanted` cap.
3. `source-ats-lever`, `source-ats-ashby`: the same location pre-filter before the cap. URLs unchanged
   (always on jobs.lever.co / jobs.ashbyhq.com).
4. `source-indeed`: after the GraphQL scrape, `jobUrlDirect` links that are embedded Greenhouse/Ashby
   jobs go through `EmbeddedAtsUrlResolver` (common HTTP client, no scraping proxy, no retries, 15 s timeout).
5. `source-ats-workday`, country sweep:
   - **Rotation** (`planWorkdaySweep`): every tenant gets its newest `WORKDAY_SWEEP_FRESH` (3) jobs each sweep. The rest of
     the budget reads a window over each tenant's older jobs that moves on every `WORKDAY_SWEEP_CYCLE_MS` (2 h), sized
     for a full pass every `WORKDAY_SWEEP_CYCLES_PER_PASS` (12) sweeps when the budget allows. Windows wrap at the
     tenant's count, capped at `WORKDAY_MAX_LIST_OFFSET` (2,000). Before, every sweep read the same newest page, and Ritwiz
     held 12–33% of a tenant's India openings (Thermo Fisher 51/319, NVIDIA 29/242, 3M 37/111) and 24 of Accenture's 33,622.
   - A tenant probe answered HTTP 429 is retried once after 5–10 s; probe concurrency 8 → 4.
   - **Registry 90 → 199 tenants:** every Workday tenant behind 3+ active India jobs in Ritwiz JobPost apply links on
     2026-11-19 (mostly Indeed employer links), with company/wd/site taken from those links.
   - Without a sweep plan (`companySlug` searches), listing is unchanged: the top `resultsWanted` jobs.

6. `source-wellfound`, rewritten: plain HTTP reads of the public location pages
   (`https://wellfound.com/location/{slug}?page=N`), parsing the Apollo cache in `__NEXT_DATA__`:
   20 companies a page with up to 3 listings each (full markdown description, locations, remote scope,
   pay, live date). India reported 5,284 jobs from 1,994 companies over 100 pages (2026-11-19).
   - `resultsWanted` becomes up to 10 pages (about 50 jobs each), 3–7 s apart; the page window moves on
     every 2-hour cycle (`rotatingPages`), re-planned once a page reports the real page count.
   - Needs `location`; no worldwide crawl. Listings live over 180 days (or `hoursOld`) and co-founder
     posts are skipped. A non-200 or a page without `__NEXT_DATA__` ends the scrape (never retried around).
   - Replaces the Playwright version, which loaded `/jobs` and found nothing after the page data changed.
7. `source-ycombinator`: without a keyword but with a `location`, reads YC's location page
   (`https://www.ycombinator.com/jobs/location/{slug}`) and the role pages it links to for that
   location (`/jobs/role/{role}/{slug}`, at most 10), one page at a time; same job ids, so details still
   come from workatastartup.com. For India, postings naming India come first. Falls back to the
   ~27-job worldwide sample when the location page has nothing.

## Non-goals
- No change for callers that pass no `location` with a `companySlug` (behaviour identical).
- LinkedIn offsite links (not available to guests).
- startup.jobs India pages and Instahyre: both sit behind Cloudflare's bot challenge ("Just a moment…",
  HTTP 403 to plain clients, 2026-11-19); this spec does not get around it. startup.jobs' feed ignores
  `location`, so it stays the worldwide feed.
- topstartups.io as a scraper: its India cards carry no description; its apply links (all Greenhouse,
  Lever, Ashby, Workable) were used once to find Ritwiz Tier A seeds instead.
- Workday Tier A seeds per tenant: the rotating sweep covers the same tenants with fewer repeat reads.
- Workday tenants with more than 2,000 India openings (Accenture) beyond the 2,000 newest: would need sub-facets (city).

## Test plan
- Unit: `packages/common/__tests__/ats-url-resolver.spec.ts` (URL builder, detection, guesses, resolver
  confirm/miss/error/Ashby), `location-parser.spec.ts` (`mayBeInLocation` table),
  `source-ats-greenhouse/__tests__/greenhouse.service.spec.ts` (embedded vs hosted URL, filter before cap).
  `source-ats-workday/__tests__/workday-country-sweep.spec.ts`: planner (fresh, window size, pass coverage, small
  budgets, offset cap), two sweeps a cycle apart reading disjoint older jobs, 429 retry. Its list mocks now honour
  offset/limit like CXS does. Lever, Ashby and LinkedIn specs still pass unchanged.
- `source-wellfound/__tests__/wellfound.service.spec.ts` (new): page parsing, listing mapping, page rotation,
  stale skip, block stop, re-planning. `source-ycombinator/__tests__/ycombinator.service.spec.ts` (new):
  India and role pages, India-first order, de-duplication, fallback.
- Live, read-only (2026-11-19): Wellfound 2 pages → 72 jobs, 70 kept for India, all with full descriptions;
  YC 9 India pages → 28 jobs, 15 kept for India.
- Not verified live: Workday answered HTTP 429 to this PC, so deep offsets under the India facet are checked after
  deploy in the ever-jobs logs (`Workday: fetched N jobs at offset X`).
- Live, read-only (2026-11-19): in-process plugins against public board APIs, mapped through Ritwiz's
  intake (`mapEverJobsJob`, `failsCountry(['IN'])`) and its `applyUrlRank`. For 20 seeded boards,
  auto-appliable India jobs went from 463 to 573. With 37 new seeds, the total is 1,494.

## Rollout
Deploy before or after the Ritwiz Backend change; either order is safe. An older ever-jobs ignores
`location` on Greenhouse/Lever/Ashby seeds, so the 200 cap stays as today until this is deployed.

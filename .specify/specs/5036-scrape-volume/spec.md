# Spec 5036: More new jobs per day (keyword rotation, per-site proxies)

| Field | Value |
| --- | --- |
| Spec ID | 5036 |
| Slug | scrape-volume |
| Status | implemented |
| Owner | agent |
| Created | 2026-11-10 |
| Last updated | 2026-11-10 |

## Problem
The owner wants 5,000–10,000 new jobs a day for matching. Ritwiz stored 450–4,300 a day from 2026-10-31 to 11-09.

Findings from production on 2026-11-10 (Ritwiz `ScrapeCycleSearch` and ever-jobs logs in Log Analytics):
- The main board query runs with an empty keyword every two hours. It returns 2,100–2,400 jobs a cycle, of which 7–103 are new. Each board sends its newest few hundred jobs, the same ones each cycle.
- Six keywords over the last 24 hours on Indeed, Naukri and LinkedIn (local run) returned 1,726 distinct jobs, 99% not yet stored.
- ever-jobs production has no `DEFAULT_PROXIES`. From its Azure IP:
  - Naukri: search API 406, browser fallback blocked; 1,262 job-page checks 403.
  - LinkedIn: 429 on search and on 319 job-page checks.
  - Internshala: 137 description fetches 403.
  - Glassdoor: location lookup 403.
  - TheMuse, Crunchboard, EchoJobs, Web3Career, Functional Works: 403, 406 or 429.
- Broken, not blocked:
  - Google: the old jobs URL redirects to `udm=8`, which only serves a "turn on JavaScript" page, and the pagination endpoint returns 404.
  - Also ReliefWeb (410), NoDesk (404), Wellfound (page data changed) and Jobicy (400).
- Dropped after scraping: the dedup engine rejects jobs without `companyName`. Fifteen RSS boards scrape about 1,000 jobs a cycle without a company and deliver none. Examples: vuejobs 500, realworkfromanywhere 134, pyjobs 100, remotefirstjobs 100.

## Scope / contracts

### Keyword rotation (Ritwiz Backend)
A query in `config/search-queries.json` may list `searchTerms` instead of one `searchTerm`, with `termsPerCycle` and `rotateEveryHours` (default 2):
- Each rotation window runs the next `termsPerCycle` keywords, one search each. Windows are fixed slices of wall-clock time, so a rerun inside a window repeats the same keywords.
- `hoursOld` is passed through to ever-jobs.
- First config: 60 keywords across job families, 5 a cycle, Indeed + Naukri + LinkedIn, India, 100 results, last 24 hours. Each keyword runs once a day. The list stays at 12 × `termsPerCycle`, and a test enforces this.
- The keyword searches come first in the cycle. If a cycle runs past its timeout, the unfinished search is then the main query, which the next cycle reuses.

### Per-site default proxies (ever-jobs)
`DEFAULT_PROXY_SITES` (comma-separated site ids) limits the `DEFAULT_PROXIES` pool to those sites. When empty, the pool applies to every site, as before. A caller's own `proxies` always win.

## Not changed
- ever-jobs dedup stays on for the Backend's submits. Its near-duplicate merge catches the same job on two boards under slightly different titles, which the Backend's exact key would not.
- The jobs without a company need their scrapers to fill it in (for example from "Title at Company"). That is a follow-up per board.
- Google needs a browser and, from a datacenter IP, a proxy or a search API. Not attempted here.

## Rollout (owner)
- Deploy the Backend. Expected: about 5 × 290 jobs returned per cycle from the keyword searches, most of them new. LinkedIn and Naukri yield less while unproxied.
- Optional, for LinkedIn and Naukri at full rate: buy an Indian residential proxy, then set `DEFAULT_PROXIES` and `DEFAULT_PROXY_SITES=linkedin,naukri` on `rz-ever-jobs`.
- Watch the cycle length. The Cloud Run task timeout for `aca-scrape-cycle` is 3,000 s with one retry, and cycles already take 32–64 minutes.

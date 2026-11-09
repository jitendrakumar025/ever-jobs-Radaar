# Spec 5032: Paste a job link → add the company (ATS URL resolver)

## Problem
The owner finds job postings on company career sites (e.g. `apply.workable.com/innovaccer-analytics/j/…`, `athenainfonomics.keka.com/careers/applyjob/…`) and wants those companies scraped. Today that means working out the ATS and slug by hand, checking the plugin works, and editing the Backend's `config/companies.json`.

## Scope / contracts
- **`resolveAtsFromUrl(url)`** in `@ever-jobs/common`: a pure function returning either `{ site, companySlug }` or `{ unsupported: reason }`. Slugs come back in each plugin's own `companySlug` format:

  | ATS | Link pattern | Slug |
  |---|---|---|
  | Greenhouse | `(job-)boards(.eu).greenhouse.io/{slug}` | `{slug}` |
  | Lever | `jobs.(eu.)lever.co/{slug}` | `{slug}` |
  | Ashby | `jobs.ashbyhq.com/{slug}` | `{slug}` |
  | Workable | `apply.workable.com/{slug}` | `{slug}` (not `/j/{id}`, which has no company) |
  | SmartRecruiters | `jobs.\|careers.smartrecruiters.com/{Company}` | `{Company}` |
  | BambooHR, Recruitee, Breezy, JazzHR (`applytojob.com`), Keka, Eightfold, Factorial, greytHR, Pinpoint, Personio (`jobs.personio.*`) | subdomain | `{subdomain}` |
  | Zoho Recruit | `{x}.zohorecruit.{com\|in\|eu}` | `{x}` on `.com`, otherwise the full host |
  | Manatal | `careers-page.com/{slug}` | `{slug}` |
  | Workday | `{c}.wd{N}.myworkdayjobs.com/[locale/]{site}/…` | `{c}:{N}:{site}` |
  | Dover | `jobs.dover.com/{slug}/…`, `app.dover.com/jobs\|apply/{slug}` | `{slug}` |
  | Taleo | `{c}.taleo.net/careersection/{section}/…` | `{c}:{section}` |
  | iCIMS | `{x}.icims.com` | full subdomain |
  | Rippling | `ats.rippling.com/{slug}` | `{slug}` |
  | Jobvite | `jobs.jobvite.com/{slug}` | `{slug}` |
  | Join | `join.com/companies/{slug}` | `{slug}` |

  Links that carry no company identifier (`apply.workable.com/j/{id}`, `?gh_jid=` on a custom domain, `jobs.dover.com/?jobId=`) return `unsupported` with a reason.
- **`POST /api/sources/resolve`** `{ urls: string[] (≤50), verify?: boolean = true, location?: string }`:
  - resolves each URL;
  - when verifying, runs that plugin's `scrape({ companySlug, resultsWanted: 10, location })` with a 90 s timeout;
  - returns `{ results: [{ url, status: ok | no_jobs | unsupported | unknown_site | error, site, companySlug, jobs, indiaJobs, companyName, sampleTitle, reason }] }`.
- **Backend `scripts/add-company.ts <url…> [--no-verify] [--dry-run] [--location India]`:**
  - calls the endpoint on `EVER_JOBS_BASE_URL`;
  - appends each `ok` result to `config/companies.json` unless the same site and slug is already there;
  - adds `"location": "India"` for ATS that filter by country (Workday, SmartRecruiters, SuccessFactors);
  - prints a summary table;
  - keeps the file's existing formatting by inserting before the closing bracket.

## Non-goals
- SuccessFactors Career Site Builder and Oracle links. Their hosts aren't recognisable, and Oracle needs a site number that seeds can't carry.
- Auto-deploying the Backend.

## Test plan
- Resolver unit tests: every pattern, the owner's five real links, the unsupported cases, garbage input.
- Controller tests with a fake registry: ok, no_jobs, unsupported, unknown site, error, India count.
- Backend node:test for the append and dedupe logic.
- Live: the owner's links resolve and verify.

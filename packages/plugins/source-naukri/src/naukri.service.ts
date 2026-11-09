import { SourcePlugin } from "@ever-jobs/plugin";

import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import {
  IScraper,
  ScraperInputDto,
  JobResponseDto,
  JobPostDto,
  LocationDto,
  CompensationDto,
  Country,
  DescriptionFormat,
  JobType,
  Site,
  getJobTypeFromString,
} from "@ever-jobs/models";
import {
  createHttpClient,
  NaukriException,
  markdownConverter,
  extractEmails,
  randomSleep,
  BrowserPool,
} from "@ever-jobs/common";
import { NAUKRI_HEADERS } from "./naukri.constants";
import { generateNkparam } from "./naukri.crypto";

const INTERN_RE = /\bintern(ship)?s?\b/i;

/**
 * Naukri has no job-type filter on its search API; an internship request with
 * no search term searches the "internship" keyword (Spec 5033).
 */
export function naukriSearchTerm(input: Pick<ScraperInputDto, "searchTerm" | "jobType">): string {
  const term = input.searchTerm?.trim() ?? "";
  if (!term && input.jobType === JobType.INTERNSHIP) return "internship";
  return term;
}

@SourcePlugin({
  site: Site.NAUKRI,
  name: "Naukri",
  category: "regional",
})
@Injectable()
export class NaukriService implements IScraper, OnModuleDestroy {
  private readonly logger = new Logger(NaukriService.name);
  private readonly baseUrl = "https://www.naukri.com/jobapi/v3/search";
  private readonly jobsPerPage = 20;
  private readonly delay = 3;
  private readonly bandDelay = 4;

  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const resultsWanted = input.resultsWanted ?? 15;

    // The raw jobapi/v3/search call requires a signed `Nkparam` token —
    // generateNkparam() (naukri.crypto.ts) mints one fresh per request via
    // the RSA public key extracted from Naukri's own client bundle, which
    // is normally sufficient on its own. The Playwright fallback exists as
    // a safety net in case Naukri ever rotates that key or changes the
    // token scheme — it drives a real browser so Naukri's own JS generates
    // the token itself, and intercepts the same jobapi/v3/search XHR the
    // page fires, so the parsing below applies unchanged either way.
    try {
      const apiJobs = await this.scrapeWithApi(input, resultsWanted);
      if (apiJobs.length > 0) {
        return new JobResponseDto(apiJobs);
      }
      this.logger.log("Naukri API returned zero results, falling back to Playwright");
    } catch (err: any) {
      this.logger.warn(`Naukri API failed: ${err.message}, falling back to Playwright`);
    }

    const playwrightJobs = await this.scrapeWithPlaywright(input, resultsWanted);
    return new JobResponseDto(playwrightJobs);
  }

  // ── Primary: raw REST call ───────────────────────────────────────────

  private async scrapeWithApi(
    input: ScraperInputDto,
    resultsWanted: number,
  ): Promise<JobPostDto[]> {
    const client = createHttpClient({
      proxies: input.proxies,
      caCert: input.caCert,
      timeout: input.requestTimeout,
    });
    client.setHeaders(NAUKRI_HEADERS);

    const jobList: JobPostDto[] = [];
    const seenIds = new Set<string>();
    let page = Math.floor((input.offset ?? 0) / this.jobsPerPage) + 1;

    while (jobList.length < resultsWanted && page <= 50) {
      this.logger.log(`Fetching Naukri jobs, page ${page}`);
      // Fresh per page — cheap (no network call), and avoids any risk of a
      // token going stale mid-loop on a slow multi-page fetch.
      client.setHeaders({ Nkparam: generateNkparam() });

      try {
        const searchTerm = naukriSearchTerm(input);
        const params: Record<string, any> = {
          noOfResults: this.jobsPerPage,
          urlType: "search_by_keyword",
          searchType: "adv",
          keyword: searchTerm,
          pageNo: page,
          k: searchTerm,
          seoKey: `${searchTerm.toLowerCase().replace(/\s+/g, "-")}-jobs`,
          src: "jobsearchDesk",
          latLong: "",
        };
        if (input.location) params.location = input.location;
        if (input.isRemote) params.remote = "true";
        if (input.hoursOld) params.days = Math.ceil(input.hoursOld / 24);
        this.logger.debug(
          `Naukri API request params: ${JSON.stringify(params)}`,
        );
        const response = await client.get(this.baseUrl, { params });
        if (response.status < 200 || response.status >= 400) {
          this.logger.error(`Naukri API status ${response.status}`);
          break;
        }

        const jobDetails = response.data?.jobDetails ?? [];
        if (jobDetails.length === 0) break;

        for (const job of jobDetails) {
          if (jobList.length >= resultsWanted) break;
          const jobId = job.jobId;
          if (!jobId || seenIds.has(jobId)) continue;
          seenIds.add(jobId);

          try {
            const jobPost = this.processJob(job, jobId, input);
            // this.logger.debug(`Naukri process result for ${jobId}: ${jobPost?.description??'N/A'}`);
            if (jobPost) jobList.push(jobPost);
          } catch (err: any) {
            this.logger.warn(
              `Naukri process error for ${jobId}: ${err.message}`,
            );
          }
        }

        page++;
        await randomSleep(
          this.delay * 1000,
          (this.delay + this.bandDelay) * 1000,
        );
      } catch (err: any) {
        this.logger.error(err.message);

        if (err.response) {
          this.logger.error(
            JSON.stringify(
              {
                status: err.response.status,
                headers: err.response.headers,
                data: err.response.data,
              },
              null,
              2,
            ),
          );
        }

        throw err;
      }
    }

    return jobList.slice(0, resultsWanted);
  }

  // ── Fallback: Playwright, intercepting the same jobapi/v3/search XHR ──

  /**
   * Residential proxy pools always contain a mix of already-flagged and
   * clean exit IPs — confirmed empirically against Naukri: one exit IP got
   * an instant 403, a different one (same provider, same plan) sailed
   * through with a clean 200. A single proxy attempt is therefore not a
   * reliable signal of "this provider doesn't work" — retry across the
   * pool (like the raw API path already does via HttpClient's
   * getNextProxy() rotation) before giving up.
   */
  private static readonly MAX_PROXY_ATTEMPTS = 8;

  private async scrapeWithPlaywright(
    input: ScraperInputDto,
    resultsWanted: number,
  ): Promise<JobPostDto[]> {
    const jobList: JobPostDto[] = [];
    const seenIds = new Set<string>();
    const proxies = input.proxies?.length ? input.proxies : [undefined];
    const timeoutMs = (input.requestTimeout ?? 30) * 1000;
    const searchTerm = naukriSearchTerm(input);
    const seoKey = `${searchTerm.toLowerCase().replace(/\s+/g, "-")}-jobs` || "jobs";
    let page = Math.floor((input.offset ?? 0) / this.jobsPerPage) + 1;
    let browserPage;

    try {
      // Find one working proxy by trying page 1 against up to
      // MAX_PROXY_ATTEMPTS candidates, then keep reusing it for subsequent
      // pages — no need to re-verify every page once one is confirmed good.
      const attempts = Math.min(proxies.length, NaukriService.MAX_PROXY_ATTEMPTS);
      let jobDetails: any[] | null = null;

      for (let i = 0; i < attempts; i++) {
        const proxy = proxies[i];
        browserPage = await BrowserPool.getPage({ stealth: true, proxy });

        const result = await this.fetchNaukriPage(browserPage, page, seoKey, searchTerm, input, timeoutMs);
        if (result) {
          jobDetails = result;
          break;
        }

        this.logger.warn(`Naukri Playwright: proxy attempt ${i + 1}/${attempts} blocked, trying next`);
        const context = browserPage.context();
        await browserPage.close().catch(() => {});
        await context.close().catch(() => {});
        browserPage = undefined;
      }

      if (!jobDetails) {
        this.logger.warn(`Naukri Playwright: all ${attempts} proxy attempts blocked, giving up`);
        return [];
      }

      while (jobDetails.length > 0 && jobList.length < resultsWanted) {
        const beforeCount = jobList.length;
        for (const job of jobDetails) {
          if (jobList.length >= resultsWanted) break;
          const jobId = job.jobId;
          if (!jobId || seenIds.has(jobId)) continue;
          seenIds.add(jobId);

          try {
            const jobPost = this.processJob(job, jobId, input);
            if (jobPost) jobList.push(jobPost);
          } catch (err: any) {
            this.logger.warn(`Naukri process error for ${jobId}: ${err.message}`);
          }
        }

        // If a page yields no new unique jobs, either results are exhausted
        // or the page-number suffix isn't actually changing what the site
        // returns — either way, further pages won't help.
        if (jobList.length === beforeCount) {
          this.logger.warn(`Naukri Playwright: no new jobs on page ${page}, stopping`);
          break;
        }
        if (jobList.length >= resultsWanted || page >= 50) break;

        page++;
        await randomSleep(this.delay * 1000, (this.delay + this.bandDelay) * 1000);
        jobDetails = (await this.fetchNaukriPage(browserPage!, page, seoKey, searchTerm, input, timeoutMs)) ?? [];
      }
    } catch (err: any) {
      this.logger.error(`Naukri Playwright failed: ${err.message}`);
    } finally {
      if (browserPage) {
        const context = browserPage.context();
        await browserPage.close().catch(() => {});
        await context.close().catch(() => {});
      }
    }

    return jobList.slice(0, resultsWanted);
  }

  /**
   * Navigates the given page to a Naukri search-results URL and intercepts
   * the jobapi/v3/search call the page itself fires. Returns the parsed
   * `jobDetails` array on a clean 200, or `null` if the page/call got
   * blocked (403 page load, non-200 jobapi response, or no call fired at
   * all) — callers use `null` to decide whether to retry with a different
   * proxy or stop.
   */
  private async fetchNaukriPage(
    browserPage: NonNullable<Awaited<ReturnType<typeof BrowserPool.getPage>>>,
    page: number,
    seoKey: string,
    searchTerm: string,
    input: ScraperInputDto,
    timeoutMs: number,
  ): Promise<any[] | null> {
    const url = new URL(`https://www.naukri.com/${seoKey}${page > 1 ? `-${page}` : ""}`);
    if (searchTerm) url.searchParams.set("k", searchTerm);
    if (input.location) url.searchParams.set("l", input.location);

    this.logger.log(`Naukri Playwright: navigating to page ${page}`);

    // Match ANY response to jobapi/v3/search, not just 200 — if Naukri's
    // own page-triggered call also gets blocked (e.g. the same 406 the raw
    // API call gets), we want to see and log that explicitly instead of
    // silently waiting out the full timeout with no signal at all.
    const responsePromise = browserPage
      .waitForResponse((res) => res.url().includes("/jobapi/v3/search"), { timeout: timeoutMs })
      .catch(() => null);

    const gotoResponse = await browserPage
      .goto(url.toString(), { waitUntil: "domcontentloaded", timeout: timeoutMs })
      .catch((err: any) => {
        this.logger.warn(`Naukri Playwright: navigation failed on page ${page}: ${err.message}`);
        return null;
      });
    if (gotoResponse) {
      this.logger.log(
        `Naukri Playwright: page loaded, status=${gotoResponse.status()}, finalUrl=${browserPage.url()}`,
      );
    }

    // A non-2xx page load means Naukri's edge blocked the request before
    // any of its own JS ran — the jobapi/v3/search call this waits for will
    // never fire, so don't burn the full timeoutMs finding that out. This
    // is what makes multi-proxy retry actually cheap (seconds, not minutes
    // per blocked attempt) rather than merely correct.
    if (!gotoResponse || gotoResponse.status() < 200 || gotoResponse.status() >= 300) {
      this.logger.warn(`Naukri Playwright: page blocked on page ${page} (status=${gotoResponse?.status() ?? "none"}), not waiting for jobapi`);
      return null;
    }

    const apiResponse = await responsePromise;
    if (!apiResponse) {
      this.logger.warn(`Naukri Playwright: no jobapi response intercepted on page ${page} (page may be blocked before its own JS runs)`);
      return null;
    }
    if (apiResponse.status() !== 200) {
      const body = await apiResponse.text().catch(() => "");
      this.logger.warn(
        `Naukri Playwright: jobapi responded ${apiResponse.status()} on page ${page} — ${body.slice(0, 200)}`,
      );
      return null;
    }

    const data = await apiResponse.json().catch(() => null);
    return data?.jobDetails ?? [];
  }

  async onModuleDestroy(): Promise<void> {
    await BrowserPool.close();
  }

  private processJob(
    job: any,
    jobId: string,
    input: ScraperInputDto,
  ): JobPostDto | null {
    const title = job.title ?? "N/A";
    const company = job.companyName ?? "N/A";

    // Spec 5033: the "internship" keyword also matches jobs that only mention
    // internships in the description, so keep intern-titled or -tagged roles.
    const internship = input.jobType === JobType.INTERNSHIP;
    if (internship && !INTERN_RE.test(`${title} ${job.tagsAndSkills ?? ""}`)) return null;

    // Location
    const location = this.getLocation(job.placeholders ?? []);

    // Compensation (Indian salary format)
    const compensation = this.getCompensation(job.placeholders ?? []);

    // Date
    const datePosted = this.parseDate(
      job.footerPlaceholderLabel,
      job.createdDate,
    );

    // URL
    const jobUrl = `https://www.naukri.com${job.jdURL ?? `/job/${jobId}`}`;

    // Description
    let description = job.jobDescription ?? null;
    if (description && input.descriptionFormat === DescriptionFormat.MARKDOWN) {
      description = markdownConverter(description) ?? description;
    }

    // Remote detection
    const remoteKeywords = ["remote", "work from home", "wfh"];
    const fullText =
      `${title} ${description ?? ""} ${location.displayLocation()}`.toLowerCase();
    const isRemote = remoteKeywords.some((kw) => fullText.includes(kw));

    // Work from home type
    const workFromHomeType = this.inferWorkFromHomeType(
      job.placeholders ?? [],
      title,
      description ?? "",
    );

    // Skills
    const skills = job.tagsAndSkills
      ? job.tagsAndSkills.split(",").map((s: string) => s.trim())
      : null;

    return new JobPostDto({
      id: `nk-${jobId}`,
      title,
      companyName: company,
      companyUrl: job.staticUrl
        ? `https://www.naukri.com/${job.staticUrl}`
        : null,
      location,
      isRemote,
      datePosted: datePosted?.toISOString().split("T")[0] ?? null,
      jobUrl,
      compensation,
      description,
      emails: extractEmails(description),
      companyLogo: job.logoPathV3 ?? job.logoPath ?? null,
      skills,
      experienceRange: job.experienceText ?? null,
      companyRating: job.ambitionBoxData?.AggregateRating
        ? parseFloat(job.ambitionBoxData.AggregateRating)
        : null,
      companyReviewsCount: job.ambitionBoxData?.ReviewsCount ?? null,
      vacancyCount: job.vacancy ?? null,
      workFromHomeType,
      ...(internship ? { jobType: [JobType.INTERNSHIP] } : {}),
      site: Site.NAUKRI,
    });
  }

  private getLocation(placeholders: any[]): LocationDto {
    for (const p of placeholders) {
      if (p.type === "location") {
        const parts = (p.label ?? "").split(", ");
        return new LocationDto({
          city: parts[0] || null,
          state: parts.length > 1 ? parts[1] : null,
          country: Country.INDIA,
        });
      }
    }
    return new LocationDto({ country: Country.INDIA });
  }

  private getCompensation(placeholders: any[]): CompensationDto | null {
    for (const p of placeholders) {
      if (p.type === "salary") {
        const text = (p.label ?? "").trim();
        if (text === "Not disclosed") return null;

        const match = text.match(
          /(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*(Lacs|Lakh|Cr)/i,
        );
        if (!match) return null;

        let minSalary = parseFloat(match[1]);
        let maxSalary = parseFloat(match[2]);
        const unit = match[3].toLowerCase();

        if (unit === "lacs" || unit === "lakh") {
          minSalary *= 100000;
          maxSalary *= 100000;
        } else if (unit === "cr") {
          minSalary *= 10000000;
          maxSalary *= 10000000;
        }

        return new CompensationDto({
          minAmount: Math.round(minSalary),
          maxAmount: Math.round(maxSalary),
          currency: "INR",
        });
      }
    }
    return null;
  }

  private parseDate(
    label: string | null,
    createdDate: number | null,
  ): Date | null {
    const now = new Date();
    if (!label) {
      if (createdDate) return new Date(createdDate);
      return null;
    }
    const lbl = label.toLowerCase();
    if (
      lbl.includes("today") ||
      lbl.includes("just now") ||
      lbl.includes("few hours")
    ) {
      return now;
    }
    if (lbl.includes("ago")) {
      const match = lbl.match(/(\d+)\s*day/);
      if (match) {
        const days = parseInt(match[1], 10);
        return new Date(now.getTime() - days * 86400000);
      }
    }
    if (createdDate) return new Date(createdDate);
    return null;
  }

  private inferWorkFromHomeType(
    placeholders: any[],
    title: string,
    description: string,
  ): string | null {
    const locStr = (
      placeholders.find((p: any) => p.type === "location")?.label ?? ""
    ).toLowerCase();
    const fullText = `${locStr} ${title.toLowerCase()} ${description.toLowerCase()}`;
    if (fullText.includes("hybrid")) return "Hybrid";
    if (fullText.includes("remote")) return "Remote";
    if (fullText.includes("work from office")) return "Work from office";
    return null;
  }
}

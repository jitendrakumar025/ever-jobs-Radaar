import { SourcePlugin } from '@ever-jobs/plugin';

import { Injectable, Logger } from '@nestjs/common';
import * as cheerio from 'cheerio';
import { fetch as impersonateFetch } from 'wreq-js';
import {
  IScraper, ScraperInputDto, JobResponseDto, JobPostDto,
  LocationDto, CompensationDto, CompensationInterval,
  DescriptionFormat, Site, getJobTypeFromString,
} from '@ever-jobs/models';
import {
  ZipRecruiterException, markdownConverter, plainConverter,
  extractEmails, randomSleep,
} from '@ever-jobs/common';
import { ZIPRECRUITER_HEADERS, buildZipRecruiterSessionBody } from './ziprecruiter.constants';

interface ZipRecruiterJobDetail {
  description: string | null;
  jobUrlDirect: string | null;
}

@SourcePlugin({
  site: Site.ZIP_RECRUITER,
  name: 'ZipRecruiter',
  category: 'job-board',
})
@Injectable()
export class ZipRecruiterService implements IScraper {
  private readonly logger = new Logger(ZipRecruiterService.name);
  private readonly baseUrl = 'https://api.ziprecruiter.com/jobs-app/jobs';
  private readonly delay = 5;
  private readonly bandDelay = 5;

  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    // TLS/JA3 fingerprint impersonation (wreq-js), same technique as
    // source-indeed/source-instahyre — confirmed live that api.ziprecruiter.com
    // sits behind a Cloudflare WAF that checks the TLS handshake, not just
    // headers: even with byte-correct headers, a plain HTTP client (axios/
    // fetch) still gets {"error_code":"forbidden cf-waf"}; chrome_120
    // impersonation gets past that specific check (error code changes to a
    // different, IP-reputation-style block — see fetchImpersonated).
    const browserProfile = 'chrome_120' as const;
    // Not needed to clear the cf-waf header check (confirmed live), but a
    // residual IP-reputation-style block (`{"error_code":"forbidden aa"}`)
    // remained even with correct headers + impersonation from every test IP
    // tried (5/5 retries, not intermittent) — a quality (e.g. residential)
    // proxy here is the most likely way to clear that layer, so it's wired
    // through like every other proxy-aware plugin rather than left unused.
    // NOTE: www.ziprecruiter.com (the detail-page domain used below) is a
    // SEPARATE Cloudflare zone and was NOT blocked in testing — only
    // api.ziprecruiter.com was.
    const proxy = input.proxies?.[0];

    // Initialize session — must be form-urlencoded with a repeated `property`
    // key (see buildZipRecruiterSessionBody), not JSON; the endpoint 403s
    // otherwise.
    try {
      await this.fetchImpersonated('https://api.ziprecruiter.com/jobs-app/event', browserProfile, {
        method: 'POST',
        headers: { ...ZIPRECRUITER_HEADERS, 'content-type': 'application/x-www-form-urlencoded' },
        body: buildZipRecruiterSessionBody().toString(),
        proxy,
      });
    } catch (err: any) {
      this.logger.warn(`ZipRecruiter session init failed: ${err.message}`);
    }

    const rawJobs: any[] = [];
    const resultsWanted = input.resultsWanted ?? 15;
    let continueToken: string | null = null;
    const seenKeys = new Set<string>();

    while (rawJobs.length < resultsWanted) {
      this.logger.log(`Fetching ZipRecruiter jobs, page ${Math.floor(rawJobs.length / 20) + 1}`);

      try {
        const params = this.buildParams(input, continueToken);
        const url = new URL(this.baseUrl);
        for (const [key, value] of Object.entries(params)) {
          url.searchParams.set(key, String(value));
        }
        const res = await this.fetchImpersonated(url.toString(), browserProfile, { headers: ZIPRECRUITER_HEADERS, proxy });
        const data = await res.json<any>();

        const jobs = data.jobs ?? [];
        // The reference implementation reads `continue`, not `continue_token`
        // — the API response uses the former; the latter never existed.
        continueToken = data.continue ?? null;

        if (jobs.length === 0) break;

        for (const job of jobs) {
          if (rawJobs.length >= resultsWanted) break;
          // `listing_key`, not `job_id`/`id` — confirmed against the
          // reference; the list response has no `job_id`/`id` field at all.
          const key = job.listing_key;
          if (!key || seenKeys.has(key)) continue;
          seenKeys.add(key);
          rawJobs.push(job);
        }

        if (!continueToken) break;
        await randomSleep(this.delay * 1000, (this.delay + this.bandDelay) * 1000);
      } catch (err: any) {
        this.logger.error(`ZipRecruiter scrape error: ${err.message}`);
        break;
      }
    }

    if (rawJobs.length === 0) return new JobResponseDto([]);

    // Per-job detail-page fetch for the full description + direct apply URL
    // — the list response only has a short snippet, not the full HTML
    // description. Fanned out concurrently per CLAUDE.md, not sequentially.
    const details = await Promise.allSettled(
      rawJobs.map((job) => this.fetchJobDetail(this.buildJobUrl(job.listing_key), browserProfile, proxy)),
    );

    const jobPosts: JobPostDto[] = [];
    rawJobs.forEach((job, i) => {
      const outcome = details[i];
      const detail = outcome.status === 'fulfilled' ? outcome.value : null;
      if (outcome.status === 'rejected') {
        this.logger.debug(`ZipRecruiter: detail fetch failed for ${job.listing_key}: ${outcome.reason?.message ?? outcome.reason}`);
      }
      try {
        const jobPost = this.processJob(job, detail, input.descriptionFormat);
        if (jobPost) jobPosts.push(jobPost);
      } catch (err: any) {
        this.logger.warn(`Error processing ZipRecruiter job: ${err.message}`);
      }
    });

    return new JobResponseDto(jobPosts);
  }

  /**
   * Retry-wrapped TLS impersonation fetch. Confirmed live: even past the
   * cf-waf header check, single cold requests from a flagged/datacenter IP
   * can still get a second-layer 403 (`{"error_code":"forbidden aa"}`,
   * observed consistently, not intermittently, in direct testing) — an
   * IP-reputation/bot-score check that headers alone can't fix. Retrying
   * doesn't guarantee past this layer (it may need a residential proxy via
   * `input.proxies`), but does help with transient failures, so kept
   * consistent with the rest of this repo's impersonated-fetch call sites.
   */
  private async fetchImpersonated(
    url: string,
    browser: 'chrome_120',
    init: { method?: string; headers: Record<string, string>; body?: string; proxy?: string },
    maxAttempts = 3,
  ) {
    let lastStatus = 0;
    let lastBody = '';
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const res = await impersonateFetch(url, { browser, os: 'windows', ...init });
      if (res.status === 200) return res;
      lastStatus = res.status;
      lastBody = await res.text().catch(() => '');
      if (attempt < maxAttempts) {
        await randomSleep(1000, 3000);
      }
    }
    throw new ZipRecruiterException(`HTTP ${lastStatus} after ${maxAttempts} attempts: ${lastBody.slice(0, 200)}`);
  }

  // Literal double slash (`/jobs//j?lvk=`) — matches the reference exactly,
  // not a typo to "fix".
  private buildJobUrl(listingKey: string): string {
    return `https://www.ziprecruiter.com/jobs//j?lvk=${listingKey}`;
  }

  /**
   * Fetches the job's own detail page for the full HTML description (the
   * list response only has a short snippet) and the direct apply URL,
   * ported from the reference's `_get_descr()`. www.ziprecruiter.com is a
   * separate Cloudflare zone from api.ziprecruiter.com and was reachable
   * in direct testing (unlike the API), but the exact selectors below
   * (`div.job_description`, `section.company_description`, the embedded
   * `<script type="application/json">` model blob) could NOT be verified
   * against a real listing page — every path to a real `listing_key`
   * (the list API, and the website's own client-side job data) goes
   * through the same blocked api.ziprecruiter.com backend. Ported as-is
   * from the current reference; verify against a real job once past the
   * API block.
   */
  private async fetchJobDetail(
    jobUrl: string,
    browser: 'chrome_120',
    proxy: string | undefined,
  ): Promise<ZipRecruiterJobDetail> {
    const res = await impersonateFetch(jobUrl, {
      browser,
      os: 'windows',
      headers: { 'user-agent': ZIPRECRUITER_HEADERS['user-agent'] },
      proxy,
    });
    if (res.status !== 200) {
      throw new ZipRecruiterException(`Detail page HTTP ${res.status}`);
    }
    const html = await res.text();
    const $ = cheerio.load(html);

    const jobDescriptionHtml = $('div.job_description').first().html() ?? '';
    const companyDescriptionHtml = $('section.company_description').first().html() ?? '';
    const description = (jobDescriptionHtml + companyDescriptionHtml).trim() || null;

    let jobUrlDirect: string | null = null;
    $('script[type="application/json"]').each((_, el) => {
      if (jobUrlDirect) return;
      try {
        const json = JSON.parse($(el).html() ?? '');
        const saveJobUrl: string = json?.model?.saveJobURL ?? '';
        const match = /job_url=(.+)/.exec(saveJobUrl);
        if (match) jobUrlDirect = decodeURIComponent(match[1]);
      } catch {
        // Not every application/json block on the page is the job model — ignore parse failures.
      }
    });

    return { description, jobUrlDirect };
  }

  private buildParams(input: ScraperInputDto, continueToken: string | null): Record<string, any> {
    // Param names/shape ground-truthed against the current python-jobspy
    // reference (jobspy/ziprecruiter/util.py add_params) — `radius_miles`,
    // `days_ago`, `continue_token`, and `form` never existed on the real
    // API; it's `radius`, `days`, `continue_from`, and no `form` param.
    const params: Record<string, any> = {
      search: input.searchTerm ?? '',
      location: input.location ?? '',
    };
    if (continueToken) params.continue_from = continueToken;
    if (input.hoursOld) params.days = Math.max(Math.floor(input.hoursOld / 24), 1);
    if (input.distance) params.radius = input.distance;
    if (input.easyApply) params.zipapply = 1;
    if (input.isRemote) params.remote = 1;
    if (input.jobType) {
      const typeMap: Record<string, string> = {
        fulltime: 'full_time',
        parttime: 'part_time',
        contract: 'contractor',
        internship: 'intern',
        temporary: 'temporary',
      };
      params.employment_type = typeMap[input.jobType] ?? '';
    }
    return params;
  }

  /**
   * Field names ground-truthed against the current python-jobspy reference
   * (jobspy/ziprecruiter/__init__.py `_process_job`) — several here were
   * wrong before (`job_id`/`id` instead of `listing_key`, `job_url`/`url`
   * instead of a constructed URL, `salary_min_annual`/`salary_max_annual`
   * instead of `compensation_min`/`compensation_max`), never verified
   * against a real response.
   */
  private processJob(job: any, detail: ZipRecruiterJobDetail | null, format?: DescriptionFormat): JobPostDto | null {
    const title = job.name;
    if (!title || !job.listing_key) return null;

    const jobUrl = this.buildJobUrl(job.listing_key);

    let description: string | null = detail?.description ?? job.job_description ?? null;
    if (description) {
      if (format === DescriptionFormat.MARKDOWN) description = markdownConverter(description) ?? description;
      else if (format === DescriptionFormat.PLAIN) description = plainConverter(description) ?? description;
    }

    const location = new LocationDto({
      city: job.job_city ?? null,
      state: job.job_state ?? null,
      country: job.job_country ?? null,
    });

    let compensation: CompensationDto | null = null;
    if (job.compensation_min != null || job.compensation_max != null) {
      const interval = job.compensation_interval === 'annual' ? CompensationInterval.YEARLY : job.compensation_interval;
      compensation = new CompensationDto({
        minAmount: job.compensation_min != null ? Number(job.compensation_min) : null,
        maxAmount: job.compensation_max != null ? Number(job.compensation_max) : null,
        interval: interval ?? undefined,
        currency: job.compensation_currency ?? 'USD',
      });
    }

    const employmentType = (job.employment_type ?? '').toLowerCase();
    const jobType = getJobTypeFromString(employmentType.replace('_', ''));

    const datePosted = job.posted_time ? String(job.posted_time).replace(/Z$/, '').split('T')[0] : null;

    return new JobPostDto({
      id: `zr-${job.listing_key}`,
      title,
      companyName: job.hiring_company?.name ?? null,
      companyUrl: job.hiring_company?.url ?? null,
      jobUrl,
      jobUrlDirect: detail?.jobUrlDirect ?? null,
      location,
      compensation,
      description,
      datePosted,
      jobType: jobType ? [jobType] : null,
      emails: extractEmails(description),
      companyLogo: job.hiring_company?.logo ?? null,
      listingType: job.buyer_type ?? null,
      site: Site.ZIP_RECRUITER,
    });
  }
}

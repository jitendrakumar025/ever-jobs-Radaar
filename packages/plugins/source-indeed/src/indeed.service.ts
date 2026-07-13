import { SourcePlugin } from '@ever-jobs/plugin';

import { Injectable, Logger } from '@nestjs/common';
import * as cheerio from 'cheerio';
import { fetch as impersonateFetch } from 'wreq-js';
import {
  IScraper,
  ScraperInputDto,
  JobResponseDto,
  JobPostDto,
  LocationDto,
  CompensationDto,
  DescriptionFormat,
  Country,
  Site,
  getIndeedDomain,
  getJobTypeFromString,
} from '@ever-jobs/models';
import {
  createHttpClient,
  IndeedException,
  markdownConverter,
  plainConverter,
  extractEmails,
  randomSleep,
} from '@ever-jobs/common';
import { INDEED_HEADERS, JOB_SEARCH_QUERY } from './indeed.constants';
import { getJobType, getCompensation, isJobRemote } from './indeed.utils';

@SourcePlugin({
  site: Site.INDEED,
  name: 'Indeed',
  category: 'job-board',
})
@Injectable()
export class IndeedService implements IScraper {
  private readonly logger = new Logger(IndeedService.name);
  private readonly delay = 5;
  private readonly bandDelay = 5;
  private readonly htmlPageSize = 10;

  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const resultsWanted = input.resultsWanted ?? 15;

    // apis.indeed.com/graphql is Indeed's official partner API — it requires
    // OAuth2 (client_credentials, registered app), which we don't have; the
    // legacy `indeed-api-key` header (see indeed.constants.ts) is a
    // reverse-engineered mobile-app credential that's now hard-blocked by
    // Cloudflare regardless of IP or TLS fingerprint (confirmed via direct
    // testing — this is not a guess). The consumer-facing www.indeed.com
    // site has separate, weaker protection that genuine TLS/JA3 fingerprint
    // impersonation (wreq-js) gets past cleanly with no proxy needed —
    // confirmed live. HTML scraping is therefore the default path;
    // scrapeWithGraphQL() is kept intact and used only as a fallback, in
    // case Cloudflare's rules ever loosen or OAuth credentials get added.
    try {
      const htmlJobs = await this.scrapeWithHtml(input, resultsWanted);
      if (htmlJobs.length > 0) {
        return new JobResponseDto(htmlJobs);
      }
      this.logger.log('Indeed HTML scrape returned zero results, falling back to GraphQL API');
    } catch (err: any) {
      this.logger.warn(`Indeed HTML scrape failed: ${err.message}, falling back to GraphQL API`);
    }

    const graphqlJobs = await this.scrapeWithGraphQL(input, resultsWanted);
    return new JobResponseDto(graphqlJobs);
  }

  // ── Fallback: official GraphQL API (unchanged) ───────────────────────

  private async scrapeWithGraphQL(
    input: ScraperInputDto,
    resultsWanted: number,
  ): Promise<JobPostDto[]> {
    const client = createHttpClient(input);

    const country = input.country ?? Country.USA;
    const { subdomain, apiCountryCode } = getIndeedDomain(country);

    const headers = { ...INDEED_HEADERS, 'indeed-co': apiCountryCode };
    client.setHeaders(headers);

    const apiUrl = `https://apis.indeed.com/graphql`;

    const jobList: JobPostDto[] = [];
    let cursor: string | null = null;
    const seenIds = new Set<string>();

    while (jobList.length < resultsWanted) {
      this.logger.log(`Fetching Indeed jobs, cursor: ${cursor ?? 'initial'}`);

      try {
        const variables: any = {
          what: input.searchTerm ?? '',
          location: input.location ?? '',
          radius: input.distance ?? 50,
        };
        if (cursor) variables.cursor = cursor;
        if (input.hoursOld) variables.fromAge = String(Math.ceil(input.hoursOld / 24));

        const filters: any[] = [];
        if (input.jobType) filters.push({ name: 'jobtype', value: input.jobType });
        if (input.isRemote) filters.push({ name: 'remotejob', value: 'true' });
        if (filters.length > 0) variables.filters = filters;

        const response = await client.post(apiUrl, {
          query: JOB_SEARCH_QUERY,
          variables,
        });

        const data = response.data?.data?.jobSearch;
        if (!data) {
          this.logger.warn('No data in Indeed response');
          break;
        }

        cursor = data.pageInfo?.nextCursor ?? null;
        const results = data.results ?? [];

        if (results.length === 0) break;

        for (const result of results) {
          if (jobList.length >= resultsWanted) break;

          const job = result.job;
          if (!job) continue;

          const jobKey = job.key;
          if (seenIds.has(jobKey)) continue;
          seenIds.add(jobKey);

          try {
            const jobPost = this.processGraphQLJob(job, subdomain, input.descriptionFormat);
            if (jobPost) {
              jobList.push(jobPost);
            }
          } catch (err: any) {
            this.logger.warn(`Error processing Indeed job ${jobKey}: ${err.message}`);
          }
        }

        if (!cursor) break;
        await randomSleep(this.delay * 1000, (this.delay + this.bandDelay) * 1000);
      } catch (err: any) {
        this.logger.error(`Indeed scrape error: ${err.message}`);
        break;
      }
    }

    return jobList;
  }

  private processGraphQLJob(job: any, subdomain: string, format?: DescriptionFormat): JobPostDto | null {
    const title = job.title;
    if (!title) return null;

    const employer = job.employer ?? {};
    const companyName = employer.name ?? null;
    const companyUrl = employer.companyProfile?.pageUrl
      ? `https://${subdomain}.indeed.com${employer.companyProfile.pageUrl}`
      : null;
    const companyLogo = employer.companyProfile?.images?.squareLogoUrl ?? null;
    const bannerPhotoUrl = employer.companyProfile?.images?.bannerUrl ?? null;
    const companyDescription = employer.companyProfile?.description ?? null;
    const overview = employer.companyProfile?.overview ?? {};
    const companyIndustry = overview.industryName ?? null;
    const companyNumEmployees = overview.employeeCount?.toString() ?? null;
    const companyRevenue = overview.revenue ?? null;
    const companyAddresses = employer.companyProfile?.locations?.join(', ') ?? null;

    const loc = job.location ?? {};
    const location = new LocationDto({
      city: loc.city ?? null,
      state: loc.state ?? null,
      country: loc.country ?? null,
    });

    const rawDescription = job.description?.html ?? null;
    let description = rawDescription;
    if (description) {
      if (format === DescriptionFormat.MARKDOWN) {
        description = markdownConverter(description) ?? description;
      } else if (format === DescriptionFormat.PLAIN) {
        description = plainConverter(description) ?? description;
      }
    }

    const attributes = job.attributes ?? [];
    const jobType = getJobType(attributes);
    const remote = isJobRemote(attributes);
    const comp = getCompensation(job.compensation);
    const compensation = comp
      ? new CompensationDto({
          interval: comp.interval ?? undefined,
          minAmount: comp.minAmount,
          maxAmount: comp.maxAmount,
          currency: comp.currency ?? 'USD',
        })
      : null;

    const datePosted = job.datePublished ?? job.dateOnSite ?? null;

    return new JobPostDto({
      id: `in-${job.key}`,
      title,
      companyName,
      companyUrl,
      jobUrl: `https://${subdomain}.indeed.com/viewjob?jk=${job.key}`,
      location,
      description,
      compensation,
      datePosted: datePosted ? new Date(datePosted).toISOString().split('T')[0] : null,
      jobType,
      isRemote: remote,
      emails: extractEmails(description),
      companyIndustry,
      companyLogo,
      bannerPhotoUrl,
      companyDescription,
      companyNumEmployees,
      companyRevenue,
      companyAddresses,
      site: Site.INDEED,
    });
  }

  // ── Default: HTML scraping via TLS/JA3 fingerprint impersonation ─────
  //
  // www.indeed.com's Cloudflare protection is TLS-fingerprint-based, not
  // header-based — confirmed live: a plain fetch()/curl gets 403, and even
  // a genuine Playwright/Chromium session gets 403 (likely CDP-automation
  // detection, a separate signal), but wreq-js's chrome_120 impersonation
  // profile (real Chrome TLS/JA3 handshake, no browser process) gets a
  // clean 200 with no proxy needed. Two-stage: search results pages give
  // job IDs via `data-jk`, then each job's own JSON-LD `JobPosting` block
  // (schema.org, more stable than CSS classes) gives the full record.

  private async scrapeWithHtml(
    input: ScraperInputDto,
    resultsWanted: number,
  ): Promise<JobPostDto[]> {
    const country = input.country ?? Country.USA;
    const { subdomain } = getIndeedDomain(country);

    const jobList: JobPostDto[] = [];
    const seenIds = new Set<string>();
    let start = Math.floor((input.offset ?? 0) / this.htmlPageSize) * this.htmlPageSize;
    let consecutiveEmptyPages = 0;

    while (jobList.length < resultsWanted && consecutiveEmptyPages < 2 && start < 1000) {
      const searchUrl = new URL(`https://${subdomain}.indeed.com/jobs`);
      if (input.searchTerm) searchUrl.searchParams.set('q', input.searchTerm);
      if (input.location) searchUrl.searchParams.set('l', input.location);
      if (input.isRemote) searchUrl.searchParams.set('remotejob', '032b3046-06a3-4876-8dfd-474eb5e7ed11');
      searchUrl.searchParams.set('start', String(start));

      this.logger.log(`Fetching Indeed HTML search page, start=${start}`);

      let jobIds: string[];
      try {
        jobIds = await this.fetchJobIdsFromSearchPage(searchUrl.toString());
      } catch (err: any) {
        this.logger.warn(`Indeed HTML: search page fetch failed at start=${start}: ${err.message}`);
        break;
      }

      const newIds = jobIds.filter((id) => !seenIds.has(id));
      if (newIds.length === 0) {
        consecutiveEmptyPages++;
        start += this.htmlPageSize;
        continue;
      }
      consecutiveEmptyPages = 0;

      for (const jk of newIds) {
        if (jobList.length >= resultsWanted) break;
        seenIds.add(jk);

        try {
          const jobPost = await this.fetchJobDetail(jk, subdomain, input.descriptionFormat);
          if (jobPost) jobList.push(jobPost);
        } catch (err: any) {
          this.logger.warn(`Indeed HTML: error fetching detail for ${jk}: ${err.message}`);
        }

        if (jobList.length < resultsWanted) {
          await randomSleep(this.delay * 1000, (this.delay + this.bandDelay) * 1000);
        }
      }

      start += this.htmlPageSize;
    }

    return jobList.slice(0, resultsWanted);
  }

  /**
   * TLS/JA3 fingerprint impersonation (wreq-js) meaningfully improves odds
   * against Cloudflare vs a naive client, but it is NOT a deterministic
   * bypass — confirmed live, back-to-back identical requests alternated
   * between 200 and 403. A single attempt is not a reliable signal either
   * way, so retry a few times with jitter before giving up, mirroring the
   * reference scraper's own retry-on-403 behavior.
   */
  private async fetchImpersonated(url: string, maxAttempts = 3): Promise<string> {
    let lastStatus = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const res = await impersonateFetch(url, { browser: 'chrome_120', os: 'windows' });
      if (res.status === 200) return res.text();
      lastStatus = res.status;
      if (attempt < maxAttempts) {
        await randomSleep(2000, 5000);
      }
    }
    throw new IndeedException(`HTTP ${lastStatus} after ${maxAttempts} attempts`);
  }

  /** Fetches a search-results page and extracts job IDs from `data-jk` attributes. */
  private async fetchJobIdsFromSearchPage(url: string): Promise<string[]> {
    const html = await this.fetchImpersonated(url);
    const $ = cheerio.load(html);
    const ids = new Set<string>();
    $('[data-jk]').each((_, el) => {
      const jk = $(el).attr('data-jk');
      if (jk) ids.add(jk);
    });
    return [...ids];
  }

  /**
   * Fetches one job's detail page and builds a JobPostDto from its
   * schema.org JSON-LD `JobPosting` block.
   */
  private async fetchJobDetail(
    jk: string,
    subdomain: string,
    format?: DescriptionFormat,
  ): Promise<JobPostDto | null> {
    const url = `https://${subdomain}.indeed.com/viewjob?jk=${jk}`;
    const html = await this.fetchImpersonated(url);
    const $ = cheerio.load(html);

    let posting: any = null;
    $('script[type="application/ld+json"]').each((_, el) => {
      if (posting) return;
      try {
        const data = JSON.parse($(el).html() ?? '');
        if (data['@type'] === 'JobPosting') posting = data;
      } catch {
        // Not every ld+json block on the page is a JobPosting — ignore parse
        // failures on the ones that aren't.
      }
    });

    if (!posting || !posting.title) return null;

    const address = posting.jobLocation?.address ?? {};
    const location = new LocationDto({
      city: address.addressLocality ?? null,
      state: address.addressRegion ?? null,
      country: address.addressCountry ?? null,
    });

    let description: string | null = posting.description ?? null;
    if (description) {
      if (format === DescriptionFormat.MARKDOWN) {
        description = markdownConverter(description) ?? description;
      } else if (format === DescriptionFormat.PLAIN) {
        description = plainConverter(description) ?? description;
      }
    }

    const jobType = posting.employmentType
      ? getJobTypeFromString(String(posting.employmentType).replace(/_/g, ' '))
      : null;

    const baseSalary = posting.baseSalary?.value;
    const compensation = baseSalary
      ? new CompensationDto({
          minAmount: baseSalary.minValue ?? baseSalary.value ?? null,
          maxAmount: baseSalary.maxValue ?? baseSalary.value ?? null,
          currency: posting.baseSalary?.currency ?? 'USD',
        })
      : null;

    return new JobPostDto({
      id: `in-${jk}`,
      title: posting.title,
      companyName: posting.hiringOrganization?.name ?? null,
      companyUrl: posting.hiringOrganization?.sameAs ?? null,
      companyLogo: posting.hiringOrganization?.logo ?? null,
      jobUrl: url,
      location,
      description,
      compensation,
      datePosted: posting.datePosted ? new Date(posting.datePosted).toISOString().split('T')[0] : null,
      jobType: jobType ? [jobType] : null,
      emails: extractEmails(description),
      site: Site.INDEED,
    });
  }
}

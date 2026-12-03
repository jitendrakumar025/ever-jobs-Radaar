import { SourcePlugin } from '@ever-jobs/plugin';

import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { HttpsProxyAgent } from 'https-proxy-agent';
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
  IndeedException,
  EmbeddedAtsUrlResolver,
  createHttpClient,
  embeddedAtsJob,
  markdownConverter,
  plainConverter,
  extractEmails,
  randomSleep,
} from '@ever-jobs/common';
import { INDEED_HEADERS, buildFiltersFragment, buildIndeedSearchQuery, getJobTypeAttributeKey } from './indeed.constants';
import { getJobType, getCompensation, isJobRemote, formatIndustry } from './indeed.utils';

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

  // GraphQL is now the default path — a prior "hard-blocked regardless of
  // IP or TLS fingerprint" conclusion was wrong. Confirmed live via a
  // working reference scraper hitting this exact endpoint: three request-
  // shape bugs, not a real block — (1) our api-key was corrupted/mistyped
  // past its shared prefix vs the reference's key, (2) the `indeed-app-info`
  // header (which identifies the request as the iOS Indeed App the key is
  // reverse-engineered from) was missing entirely, (3) the query used a
  // made-up schema (`employer.companyProfile.*`, a top-level `fromage`
  // argument) that GraphQL validation rejects — see indeed.constants.ts.
  // Once fixed, plain axios (no TLS impersonation, no proxy) got real data
  // back every time in direct testing — this is a much lighter-weight,
  // richer-data path than the HTML/wreq-js scrape, which is kept as a
  // fallback in case the api-key ever gets rotated/revoked.
  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const resultsWanted = input.resultsWanted ?? 15;

    try {
      const graphqlJobs = await this.scrapeWithGraphQL(input, resultsWanted);
      if (graphqlJobs.length > 0) {
        await this.resolveEmbeddedApplyLinks(graphqlJobs);
        return new JobResponseDto(graphqlJobs);
      }
      this.logger.log('Indeed GraphQL scrape returned zero results, falling back to HTML scrape');
    } catch (err: any) {
      this.logger.warn(`Indeed GraphQL scrape failed: ${err.message}, falling back to HTML scrape`);
    }

    const htmlJobs = await this.scrapeWithHtml(input, resultsWanted);
    return new JobResponseDto(htmlJobs);
  }

  // ── Default: official GraphQL API (mobile-app credential) ────────────

  private async scrapeWithGraphQL(
    input: ScraperInputDto,
    resultsWanted: number,
  ): Promise<JobPostDto[]> {
    const country = input.country ?? Country.USA;
    const { subdomain, apiCountryCode } = getIndeedDomain(country);
    const baseUrl = `https://${subdomain}.indeed.com`;

    const headers = { ...INDEED_HEADERS, 'indeed-co': apiCountryCode };
    const proxy = input.proxies?.[0];
    const apiUrl = 'https://apis.indeed.com/graphql';

    const filters = buildFiltersFragment({
      hoursOld: input.hoursOld,
      easyApply: input.easyApply,
      jobTypeKey: input.jobType ? getJobTypeAttributeKey(input.jobType) : undefined,
      isRemote: input.isRemote,
    });

    const jobList: JobPostDto[] = [];
    let cursor: string | null = null;
    const seenIds = new Set<string>();

    while (jobList.length < resultsWanted) {
      this.logger.log(`Fetching Indeed jobs (GraphQL), cursor: ${cursor ?? 'initial'}`);

      try {
        const query = buildIndeedSearchQuery({
          what: input.searchTerm,
          location: input.location,
          distance: input.distance,
          cursor,
          filters,
        });

        const response = await this.postGraphQL(apiUrl, { query }, headers, proxy);

        const data = response.data?.data?.jobSearch;
        if (!data) {
          const errMsg = response.data?.errors?.[0]?.message ?? 'no data in response';
          throw new IndeedException(`Indeed GraphQL error: ${errMsg}`);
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
            const jobPost = this.processGraphQLJob(job, baseUrl, input.descriptionFormat);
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
        this.logger.error(`Indeed GraphQL scrape error: ${err.message}`);
        break;
      }
    }

    return jobList;
  }

  /**
   * Spec 5037: an employer link (`viewJobUrl`) on a Greenhouse or Ashby board
   * embedded in the company's own site (`?gh_jid=` / `?ashby_jid=`) becomes
   * the ATS's own job link when the board can be confirmed through the ATS's
   * public API. One resolver per scrape: at most three reads per company host.
   */
  private async resolveEmbeddedApplyLinks(jobs: JobPostDto[]): Promise<void> {
    const pending = jobs.filter((job) => embeddedAtsJob(job.jobUrlDirect));
    if (pending.length === 0) return;
    // Public ATS APIs: no scraping proxy needed.
    const client = createHttpClient({ requestTimeout: 15, retries: 0 });
    const resolver = new EmbeddedAtsUrlResolver(async (url) => {
      const res = await client.get(url, { validateStatus: () => true });
      return { status: res.status, data: res.data };
    });
    let resolved = 0;
    for (const job of pending) {
      try {
        const direct = await resolver.resolve(job.jobUrlDirect!);
        if (direct !== job.jobUrlDirect) resolved++;
        job.jobUrlDirect = direct;
      } catch (err: any) {
        this.logger.warn(`Indeed: embedded ATS link not resolved for ${job.jobUrlDirect}: ${err.message}`);
      }
    }
    this.logger.log(`Indeed: ${resolved} of ${pending.length} embedded Greenhouse/Ashby links resolved to the ATS`);
  }

  /**
   * Plain axios, deliberately bypassing the shared `HttpClient`. Originally
   * routed around a Cloudflare 403 caused by `HttpClient`'s (since-removed)
   * axios-cookiejar-support wrapper conflicting with proxy agents — see
   * http-client.ts. Left as a direct axios call rather than switching back
   * to `HttpClient` since this endpoint has no other need for it (no
   * retry/rate-limit config used here).
   */
  private async postGraphQL(url: string, data: any, headers: Record<string, string>, proxy?: string) {
    const agent = proxy ? new HttpsProxyAgent(proxy) : undefined;
    return axios.post(url, data, {
      headers,
      timeout: 15000,
      ...(agent ? { httpAgent: agent, httpsAgent: agent } : {}),
    });
  }

  private processGraphQLJob(job: any, baseUrl: string, format?: DescriptionFormat): JobPostDto | null {
    const title = job.title;
    if (!title) return null;

    const employer = job.employer ?? null;
    const dossier = employer?.dossier ?? null;
    const employerDetails = dossier?.employerDetails ?? {};

    const companyName = employer?.name ?? null;
    const companyUrl = employer?.relativeCompanyPageUrl ? `${baseUrl}${employer.relativeCompanyPageUrl}` : null;
    const companyUrlDirect = dossier?.links?.corporateWebsite ?? null;
    const companyLogo = dossier?.images?.squareLogoUrl ?? null;
    const bannerPhotoUrl = dossier?.images?.headerImageUrl ?? null;
    const companyDescription = employerDetails.briefDescription ?? null;
    const companyIndustry = formatIndustry(employerDetails.industry);
    const companyNumEmployees = employerDetails.employeesLocalizedLabel ?? null;
    const companyRevenue = employerDetails.revenueLocalizedLabel ?? null;
    const companyAddresses = employerDetails.addresses?.[0] ?? null;

    const loc = job.location ?? {};
    const location = new LocationDto({
      city: loc.city ?? null,
      state: loc.admin1Code ?? null,
      country: loc.countryCode ?? null,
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
    const remote = isJobRemote(attributes, rawDescription, loc.formatted?.long ?? null);
    const comp = getCompensation(job.compensation);
    const compensation = comp
      ? new CompensationDto({
          interval: comp.interval ?? undefined,
          minAmount: comp.minAmount,
          maxAmount: comp.maxAmount,
          currency: comp.currency ?? 'USD',
        })
      : null;

    const datePosted = job.datePublished ? new Date(job.datePublished).toISOString().split('T')[0] : null;

    return new JobPostDto({
      id: `in-${job.key}`,
      title,
      companyName,
      companyUrl,
      companyUrlDirect,
      jobUrl: `${baseUrl}/viewjob?jk=${job.key}`,
      jobUrlDirect: job.recruit?.viewJobUrl ?? null,
      location,
      description,
      compensation,
      datePosted,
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

  // ── Fallback: HTML scraping via TLS/JA3 fingerprint impersonation ────
  //
  // www.indeed.com's Cloudflare protection is TLS-fingerprint-based, not
  // header-based — confirmed live: a plain fetch()/curl gets 403, and even
  // a genuine Playwright/Chromium session gets 403 (likely CDP-automation
  // detection, a separate signal), but wreq-js's chrome_120 impersonation
  // profile (real Chrome TLS/JA3 handshake, no browser process) gets a
  // clean 200 with no proxy needed. Two-stage: search results pages give
  // job IDs via `data-jk`, then each job's own JSON-LD `JobPosting` block
  // (schema.org, more stable than CSS classes) gives the full record.
  // Only reached if the GraphQL api-key path above ever stops working.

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

      const idsToFetch = newIds.slice(0, resultsWanted - jobList.length);
      idsToFetch.forEach((jk) => seenIds.add(jk));

      // Fanned out concurrently (Promise.allSettled, per CLAUDE.md) — this
      // used to be a sequential loop with a 5-10s sleep after EVERY job,
      // which is the same bottleneck class found and fixed in
      // source-internshala (there: 2-4+ minutes for resultsWanted:30, all
      // spent in per-job sequential sleeps). This path is only reached when
      // the GraphQL default fails, but that has been observed happening in
      // production, so it's a real latent risk, not just theoretical.
      const details = await Promise.allSettled(
        idsToFetch.map((jk) => this.fetchJobDetail(jk, subdomain, input.descriptionFormat)),
      );
      details.forEach((outcome, i) => {
        if (outcome.status === 'fulfilled' && outcome.value) {
          jobList.push(outcome.value);
        } else if (outcome.status === 'rejected') {
          this.logger.warn(`Indeed HTML: error fetching detail for ${idsToFetch[i]}: ${outcome.reason?.message ?? outcome.reason}`);
        }
      });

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
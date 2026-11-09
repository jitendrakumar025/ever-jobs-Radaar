import { SourcePlugin } from '@ever-jobs/plugin';

import { Injectable, Logger } from '@nestjs/common';
import {
  IScraper,
  ScraperInputDto,
  JobResponseDto,
  JobPostDto,
  LocationDto,
  Site,
  DescriptionFormat,
  Country,
  countryFromString,
  getIndeedDomain,
  type LivenessJobRef,
  type LivenessVerdict,
} from '@ever-jobs/models';
import {
  checkAtsJobResource,
  stripJobIdPrefix,
  createHttpClient,
  randomSleep,
  htmlToPlainText,
  markdownConverter,
  extractEmails,
} from '@ever-jobs/common';
import {
  SMARTRECRUITERS_API_URL,
  SMARTRECRUITERS_HEADERS,
  SMARTRECRUITERS_PAGE_SIZE,
  SMARTRECRUITERS_DETAIL_CONCURRENCY,
} from './smartrecruiters.constants';
import { SmartRecruitersJob, SmartRecruitersResponse } from './smartrecruiters.types';

@SourcePlugin({
  site: Site.SMARTRECRUITERS,
  name: 'SmartRecruiters',
  category: 'ats',
  isAts: true,
})
@Injectable()
export class SmartRecruitersService implements IScraper {
  private readonly logger = new Logger(SmartRecruitersService.name);

  /** Spec 5028: `GET /v1/companies/{c}/postings/{id}`; 404 means closed. */
  async checkLiveness(job: LivenessJobRef): Promise<LivenessVerdict | null> {
    const id = stripJobIdPrefix(job.sourceJobId, 'sr-');
    if (!job.companySlug || !id) return null;
    return checkAtsJobResource(
      `${SMARTRECRUITERS_API_URL}/${encodeURIComponent(job.companySlug)}/postings/${encodeURIComponent(id)}`,
      job.url,
    );
  }

  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const companySlug = input.companySlug;
    if (!companySlug) {
      this.logger.warn('No companySlug provided for SmartRecruiters scraper');
      return new JobResponseDto([]);
    }

    // Check for API key: per-request auth overrides env var
    const apiKey =
      input.auth?.smartrecruiters?.apiKey ?? process.env.SMARTRECRUITERS_API_KEY;
    if (apiKey) {
      try {
        const result = await this.scrapeWithApi(apiKey, companySlug, input);
        return result;
      } catch (err: any) {
        this.logger.warn(
          `SmartRecruiters authenticated API failed for ${companySlug}: ${err.message}. Falling back to public scraping.`,
        );
      }
    }

    const client = createHttpClient({
      proxies: input.proxies,
      caCert: input.caCert,
      timeout: input.requestTimeout,
    });
    client.setHeaders(SMARTRECRUITERS_HEADERS);

    const resultsWanted = input.resultsWanted ?? 100;
    const rawJobs: SmartRecruitersJob[] = [];
    let offset = 0;
    const countryParam = this.countryParam(input.location);

    try {
      this.logger.log(`Fetching SmartRecruiters jobs for company: ${companySlug}${countryParam}`);

      while (rawJobs.length < resultsWanted) {
        const url =
          `${SMARTRECRUITERS_API_URL}/${encodeURIComponent(companySlug)}/postings` +
          `?offset=${offset}&limit=${SMARTRECRUITERS_PAGE_SIZE}${countryParam}`;

        const response = await client.get(url);
        const data: SmartRecruitersResponse = response.data ?? { content: [] };
        const jobs = data.content ?? [];

        if (jobs.length === 0) break;

        this.logger.log(
          `SmartRecruiters: fetched ${jobs.length} jobs at offset ${offset} for ${companySlug}`,
        );
        rawJobs.push(...jobs.slice(0, resultsWanted - rawJobs.length));

        offset += jobs.length;

        // If we got less than page size, there are no more results
        if (jobs.length < SMARTRECRUITERS_PAGE_SIZE) break;

        // Delay between pagination requests
        await randomSleep(500, 1500);
      }
    } catch (err: any) {
      this.logger.error(`SmartRecruiters scrape error for ${companySlug}: ${err.message}`);
      // Fall through: hydrate and return whatever was listed so far.
    }

    const jobPosts = await this.hydrateAndMap(client, companySlug, rawJobs, input.descriptionFormat);
    this.logger.log(`SmartRecruiters total: ${jobPosts.length} jobs for ${companySlug}`);
    return new JobResponseDto(jobPosts);
  }

  /**
   * The public `/postings` list carries no `jobAd`, so descriptions were
   * always empty, and its `ref` is the API URL rather than the page a
   * candidate can open. Each posting's detail endpoint has both: the full
   * job ad sections and the human `postingUrl` (verified live 2026-11-06,
   * BoschGroup).
   *
   * Details are fetched in small `Promise.allSettled` batches. A failed
   * detail keeps the list data, so one bad posting never drops a job.
   */
  private async hydrateAndMap(
    client: ReturnType<typeof createHttpClient>,
    companySlug: string,
    rawJobs: SmartRecruitersJob[],
    format?: DescriptionFormat,
    headers?: Record<string, string>,
  ): Promise<JobPostDto[]> {
    const posts: JobPostDto[] = [];
    let hydrated = 0;
    for (let i = 0; i < rawJobs.length; i += SMARTRECRUITERS_DETAIL_CONCURRENCY) {
      const batch = rawJobs.slice(i, i + SMARTRECRUITERS_DETAIL_CONCURRENCY);
      const details = await Promise.allSettled(
        batch.map(async (job) => {
          if (!job.id) return null;
          const url = `${SMARTRECRUITERS_API_URL}/${encodeURIComponent(companySlug)}/postings/${encodeURIComponent(job.id)}`;
          const res = await client.get(url, headers ? { headers } : undefined);
          return (res.data ?? null) as SmartRecruitersJob | null;
        }),
      );
      batch.forEach((job, idx) => {
        const outcome = details[idx];
        const detail = outcome.status === 'fulfilled' && outcome.value ? outcome.value : null;
        if (detail) hydrated++;
        else if (outcome.status === 'rejected') {
          this.logger.warn(`SmartRecruiters detail failed for ${companySlug}/${job.id}: ${outcome.reason?.message ?? outcome.reason}`);
        }
        try {
          const post = this.processJob(detail ? { ...job, ...detail } : job, companySlug, format);
          if (post) posts.push(post);
        } catch (err: any) {
          this.logger.warn(`Error processing SmartRecruiters job ${job.id}: ${err.message}`);
        }
      });
    }
    if (rawJobs.length > 0) {
      this.logger.log(`SmartRecruiters detail hydration: ${hydrated}/${rawJobs.length} for ${companySlug}`);
    }
    return posts;
  }

  /**
   * `&country=<iso2>` when the request's free-text location names a country
   * (e.g. "India" → `&country=in`; Bosch: 571 India postings of 5,063).
   * `input.country` is deliberately not used, because ScraperInputDto
   * defaults it to USA, which would silently hide every non-US job.
   */
  private countryParam(location?: string | null): string {
    if (!location) return '';
    try {
      const country = countryFromString(location);
      if (country === Country.WORLDWIDE || country === Country.US_CANADA) return '';
      const code = getIndeedDomain(country).apiCountryCode.toLowerCase();
      return /^[a-z]{2}$/.test(code) ? `&country=${code}` : '';
    } catch {
      return '';
    }
  }

  /**
   * Fetch jobs using the authenticated SmartRecruiters API.
   * Uses X-SmartToken header auth and reuses processJob() for mapping.
   *
   * @see https://dev.smartrecruiters.com/customer-api/live-docs/
   */
  private async scrapeWithApi(
    apiKey: string,
    companySlug: string,
    input: ScraperInputDto,
  ): Promise<JobResponseDto> {
    this.logger.log(
      `SmartRecruiters: using authenticated API for company: ${companySlug}`,
    );

    const client = createHttpClient({
      proxies: input.proxies,
      caCert: input.caCert,
      timeout: input.requestTimeout,
    });

    const resultsWanted = input.resultsWanted ?? 100;
    const rawJobs: SmartRecruitersJob[] = [];
    let offset = 0;
    const headers = { Accept: 'application/json', 'X-SmartToken': apiKey };
    const countryParam = this.countryParam(input.location);

    while (rawJobs.length < resultsWanted) {
      const url =
        `${SMARTRECRUITERS_API_URL}/${encodeURIComponent(companySlug)}/postings` +
        `?offset=${offset}&limit=${SMARTRECRUITERS_PAGE_SIZE}${countryParam}`;

      const response = await client.get(url, { headers });

      const data: SmartRecruitersResponse = response.data ?? { content: [] };
      const jobs = data.content ?? [];

      if (jobs.length === 0) break;

      this.logger.log(
        `SmartRecruiters (authenticated): fetched ${jobs.length} jobs at offset ${offset} for ${companySlug}`,
      );
      rawJobs.push(...jobs.slice(0, resultsWanted - rawJobs.length));

      offset += jobs.length;

      // If we got less than page size, there are no more results
      if (jobs.length < SMARTRECRUITERS_PAGE_SIZE) break;

      // Delay between pagination requests
      await randomSleep(500, 1500);
    }

    const jobPosts = await this.hydrateAndMap(client, companySlug, rawJobs, input.descriptionFormat, headers);
    this.logger.log(
      `SmartRecruiters (authenticated) total: ${jobPosts.length} jobs for ${companySlug}`,
    );
    return new JobResponseDto(jobPosts);
  }

  private processJob(
    job: SmartRecruitersJob,
    companySlug: string,
    format?: DescriptionFormat,
  ): JobPostDto | null {
    const title = job.name;
    if (!title) return null;

    // Location
    const loc = job.location;
    const location = loc
      ? new LocationDto({
          city: loc.city ?? null,
          state: loc.region ?? null,
          country: loc.country ?? null,
        })
      : null;

    const isRemote = loc?.remote ?? false;

    // Date
    const datePosted = job.releasedDate ?? null;

    // Job URL: the detail's human `postingUrl`. The list `ref` is an
    // api.smartrecruiters.com URL that candidates cannot open.
    const jobUrl = job.postingUrl ?? `https://jobs.smartrecruiters.com/${companySlug}/${job.id}`;

    // Description from jobAd sections
    let description: string | null = null;
    const sections = job.jobAd?.sections;
    if (sections) {
      const parts = [
        sections.jobDescription?.text,
        sections.qualifications?.text,
        sections.additionalInformation?.text,
      ].filter(Boolean);

      if (parts.length > 0) {
        const rawHtml = parts.join('\n');
        if (format === DescriptionFormat.HTML) {
          description = rawHtml;
        } else if (format === DescriptionFormat.MARKDOWN) {
          description = markdownConverter(rawHtml) ?? rawHtml;
        } else {
          description = htmlToPlainText(rawHtml);
        }
      }
    }

    return new JobPostDto({
      id: `sr-${job.id}`,
      title,
      companyName: job.company?.name ?? companySlug,
      jobUrl,
      location,
      description,
      datePosted: datePosted
        ? new Date(datePosted).toISOString().split('T')[0]
        : null,
      isRemote,
      emails: extractEmails(description),
      site: Site.SMARTRECRUITERS,
      // ATS-specific fields
      atsId: job.id ?? null,
      atsType: 'smartrecruiters',
      department: job.department?.label ?? null,
      employmentType: job.typeOfEmployment?.label ?? null,
      applyUrl: job.applyUrl ?? null,
    });
  }
}

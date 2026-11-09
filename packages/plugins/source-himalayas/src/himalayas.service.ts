import { SourcePlugin } from '@ever-jobs/plugin';

import { Injectable, Logger } from '@nestjs/common';
import {
  IScraper,
  ScraperInputDto,
  JobResponseDto,
  JobPostDto,
  LocationDto,
  CompensationDto,
  CompensationInterval,
  Site,
  DescriptionFormat,
  Country,
  countryFromString,
  getCountryDisplayName,
  JobType,
} from '@ever-jobs/models';
import {
  createHttpClient,
  htmlToPlainText,
  markdownConverter,
  extractEmails,
} from '@ever-jobs/common';
import {
  HIMALAYAS_API_URL,
  HIMALAYAS_HEADERS,
  HIMALAYAS_PAGE_SIZE,
  HIMALAYAS_SEARCH_URL,
  HIMALAYAS_MAX_SEARCH_PAGES,
} from './himalayas.constants';
import { HimalayasJob, HimalayasApiResponse } from './himalayas.types';

@SourcePlugin({
  site: Site.HIMALAYAS,
  name: 'Himalayas',
  category: 'remote',
})
@Injectable()
export class HimalayasService implements IScraper {
  private readonly logger = new Logger(HimalayasService.name);

  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const resultsWanted = input.resultsWanted ?? 15;

    const client = createHttpClient({
      proxies: input.proxies,
      caCert: input.caCert,
      timeout: input.requestTimeout,
    });
    client.setHeaders(HIMALAYAS_HEADERS);

    const jobs: JobPostDto[] = [];
    const seenIds = new Set<string>();
    let offset = input.offset ?? 0;

    // Spec 5027: honour a country location via the search endpoint. The
    // browse feed ignores location, so an India query stored 51k himalayas
    // jobs of which 3% were India-eligible (2026-11-06 audit).
    // /jobs/api/search?country=India returns roles open to India-based
    // candidates (India-restricted + worldwide).
    const country = this.countryName(input.location);
    if (country) {
      return new JobResponseDto(await this.scrapeCountrySearch(client, input, country, resultsWanted));
    }

    while (jobs.length < resultsWanted) {
      const limit = Math.min(HIMALAYAS_PAGE_SIZE, resultsWanted - jobs.length);

      this.logger.log(`Fetching Himalayas jobs (offset=${offset}, limit=${limit})`);

      try {
        const response = await client.get<HimalayasApiResponse>(HIMALAYAS_API_URL, {
          params: { limit, offset },
        });

        const rawJobs = response.data?.jobs ?? [];
        if (rawJobs.length === 0) {
          this.logger.log('No more Himalayas jobs available');
          break;
        }

        this.logger.log(`Himalayas returned ${rawJobs.length} jobs (total available: ${response.data?.totalCount ?? 'unknown'})`);

        for (const raw of rawJobs) {
          if (jobs.length >= resultsWanted) break;

          const jobId = `himalayas-${raw.guid}`;
          if (seenIds.has(jobId)) continue;
          seenIds.add(jobId);

          try {
            const job = this.mapJob(raw, input.descriptionFormat);
            if (job) jobs.push(job);
          } catch (err: any) {
            this.logger.warn(`Error mapping Himalayas job ${raw.guid}: ${err.message}`);
          }
        }

        offset += rawJobs.length;

        // Stop if we got fewer results than requested (last page)
        if (rawJobs.length < limit) break;
      } catch (err: any) {
        this.logger.error(`Himalayas scrape error: ${err.message}`);
        break;
      }
    }

    return new JobResponseDto(jobs);
  }

  /** Display country name for the search API ("India"), or null when the location is not a country. */
  private countryName(location?: string | null): string | null {
    if (!location) return null;
    try {
      const c = countryFromString(location);
      if (c === Country.WORLDWIDE || c === Country.US_CANADA) return null;
      return getCountryDisplayName(c);
    } catch {
      return null;
    }
  }

  /** `/jobs/api/search?country=…&page=N[&q=…]`, 20 per page, page-numbered (no cursor). */
  private async scrapeCountrySearch(
    client: ReturnType<typeof createHttpClient>,
    input: ScraperInputDto,
    country: string,
    resultsWanted: number,
  ): Promise<JobPostDto[]> {
    const jobs: JobPostDto[] = [];
    const seen = new Set<string>();
    // Spec 5033: the search API has no employment-type parameter, but
    // `q=intern` returns intern roles (188 for India, all typed "Intern", on
    // 2026-11-07). Results are re-checked by employmentType below.
    const internship = input.jobType === JobType.INTERNSHIP;
    const q = input.searchTerm?.trim() || (internship ? 'intern' : '');
    for (let page = 1; jobs.length < resultsWanted && page <= HIMALAYAS_MAX_SEARCH_PAGES; page++) {
      let rawJobs: HimalayasJob[] = [];
      try {
        const res = await client.get<HimalayasApiResponse>(HIMALAYAS_SEARCH_URL, {
          params: { country, page, ...(q ? { q } : {}) },
        });
        rawJobs = res.data?.jobs ?? [];
        if (page === 1) this.logger.log(`Himalayas search: ${res.data?.totalCount ?? '?'} jobs open to ${country}`);
      } catch (err: any) {
        this.logger.error(`Himalayas search error (country=${country}, page=${page}): ${err.message}`);
        break;
      }
      if (rawJobs.length === 0) break;
      for (const raw of rawJobs) {
        if (jobs.length >= resultsWanted) break;
        const id = `himalayas-${raw.guid}`;
        if (seen.has(id)) continue;
        seen.add(id);
        if (internship && !/\bintern(ship)?s?\b/i.test(`${raw.employmentType ?? ''} ${raw.title ?? ''}`)) continue;
        try {
          const job = this.mapJob(raw, input.descriptionFormat);
          if (job && internship && !job.jobType?.length) job.jobType = [JobType.INTERNSHIP];
          if (job) jobs.push(job);
        } catch (err: any) {
          this.logger.warn(`Error mapping Himalayas job ${raw.guid}: ${err.message}`);
        }
      }
      if (rawJobs.length < HIMALAYAS_PAGE_SIZE) break;
    }
    return jobs;
  }

  private mapJob(raw: HimalayasJob, descriptionFormat?: DescriptionFormat): JobPostDto | null {
    if (!raw.title || !raw.applicationLink) return null;

    // Process description (Himalayas returns HTML)
    let description: string | null = raw.description ?? null;
    if (description) {
      if (descriptionFormat === DescriptionFormat.PLAIN) {
        description = htmlToPlainText(description);
      } else if (descriptionFormat === DescriptionFormat.MARKDOWN) {
        description = markdownConverter(description) ?? description;
      }
    }

    // Build compensation
    let compensation: CompensationDto | null = null;
    const hasMin = raw.minSalary != null && raw.minSalary !== 0;
    const hasMax = raw.maxSalary != null && raw.maxSalary !== 0;
    if (hasMin || hasMax) {
      compensation = new CompensationDto({
        interval: CompensationInterval.YEARLY,
        minAmount: raw.minSalary ?? null,
        maxAmount: raw.maxSalary ?? null,
        currency: raw.currency ?? 'USD',
      });
    }

    // Build location from first location restriction
    const location = new LocationDto({
      country: raw.locationRestrictions?.[0] ?? null,
    });

    // Parse date from Unix timestamp (seconds)
    let datePosted: string | null = null;
    if (raw.pubDate) {
      try {
        datePosted = new Date(raw.pubDate * 1000).toISOString().split('T')[0];
      } catch {
        datePosted = null;
      }
    }

    // Spec 5028: Unix-seconds expiry. Lets consumers close the job without an
    // HTTP check, since himalayas job pages 403 to plain clients.
    const validThrough = typeof raw.expiryDate === 'number' && raw.expiryDate > 0
      ? new Date(raw.expiryDate * 1000).toISOString()
      : null;

    return new JobPostDto({
      id: `himalayas-${raw.guid}`,
      title: raw.title,
      companyName: raw.companyName ?? null,
      companyLogo: raw.companyLogo ?? null,
      jobUrl: raw.applicationLink,
      applyUrl: raw.applicationLink,
      location,
      description,
      compensation,
      datePosted,
      validThrough,
      isRemote: true,
      employmentType: raw.employmentType ?? null,
      jobLevel: raw.seniority?.join(', ') ?? null,
      emails: extractEmails(description),
      site: Site.HIMALAYAS,
    });
  }
}

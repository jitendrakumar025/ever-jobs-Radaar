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
  Country,
  DescriptionFormat,
  JobType,
  Site,
  countryFromString,
  getIndeedDomain,
  type LivenessJobRef,
  type LivenessVerdict,
} from '@ever-jobs/models';
import {
  checkAtsJobResource,
  createHttpClient,
  extractEmails,
  htmlToPlainText,
  markdownConverter,
  randomSleep,
  stripJobIdPrefix,
} from '@ever-jobs/common';
import {
  DOVER_JOBS_DEFAULT_RESULTS,
  DOVER_JOBS_DETAIL_CONCURRENCY,
  DOVER_JOBS_DETAIL_BATCH_PAUSE_MS,
  DOVER_JOBS_RETRY_OPTIONS,
  DOVER_JOBS_HEADERS,
  DOVER_JOBS_LIST_URL,
  DOVER_JOBS_MAX_PAGES,
  DOVER_JOBS_PAGE_SIZE,
  doverJobsDetailUrl,
  doverJobsPublicUrl,
} from './doverjobs.constants';
import { DoverJobsDetail, DoverJobsListItem, DoverJobsListResponse, DoverJobsLocation } from './doverjobs.types';

const EMPLOYMENT_TYPES: Readonly<Record<string, JobType>> = {
  FULL_TIME: JobType.FULL_TIME,
  PART_TIME: JobType.PART_TIME,
  CONTRACT: JobType.CONTRACT,
  INTERNSHIP: JobType.INTERNSHIP,
};

const SALARY_INTERVALS: Readonly<Record<string, CompensationInterval>> = {
  YEARLY: CompensationInterval.YEARLY,
  MONTHLY: CompensationInterval.MONTHLY,
  WEEKLY: CompensationInterval.WEEKLY,
  DAILY: CompensationInterval.DAILY,
  HOURLY: CompensationInterval.HOURLY,
};

/**
 * jobs.dover.com: Dover's public board of verified, actively hiring startups
 * (Spec 5030). Lists every company that hires through Dover, with no company
 * slug needed.
 *
 * Location filtering is done client-side on each location's ISO-2 country:
 * the site's own country filter only matches "Remote (<country>)" postings
 * (18 of the 47 India jobs on 2026-11-07).
 */
@SourcePlugin({
  site: Site.DOVER_JOBS,
  name: 'Dover Jobs',
  category: 'niche',
})
@Injectable()
export class DoverJobsService implements IScraper {
  private readonly logger = new Logger(DoverJobsService.name);

  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const resultsWanted = input.resultsWanted ?? DOVER_JOBS_DEFAULT_RESULTS;
    const client = createHttpClient({ proxies: input.proxies, caCert: input.caCert, timeout: input.requestTimeout, ...DOVER_JOBS_RETRY_OPTIONS });
    client.setHeaders(DOVER_JOBS_HEADERS);

    const matches = this.locationMatcher(input.location);
    const kept: DoverJobsListItem[] = [];
    let total: number | undefined;

    try {
      for (let page = 0; page < DOVER_JOBS_MAX_PAGES && kept.length < resultsWanted; page++) {
        const params: Record<string, string | number> = { limit: DOVER_JOBS_PAGE_SIZE, offset: page * DOVER_JOBS_PAGE_SIZE, ordering: 'recent' };
        if (input.searchTerm?.trim()) params.q = input.searchTerm.trim();
        const res = await client.get<DoverJobsListResponse>(DOVER_JOBS_LIST_URL, { params });
        const results = res.data?.results ?? [];
        total = res.data?.count ?? total;
        for (const job of results) {
          if (kept.length >= resultsWanted) break;
          if (!job?.id || !job.title) continue;
          if (input.isRemote && job.workplace_type !== 'REMOTE') continue;
          // Spec 5033: honour an internship (or other) job-type request.
          if (input.jobType && EMPLOYMENT_TYPES[job.employment_type ?? ''] !== input.jobType) continue;
          if (!matches(job.locations ?? [])) continue;
          kept.push(job);
        }
        if (!res.data?.next || results.length === 0) break;
      }
    } catch (err: any) {
      this.logger.error(`Dover Jobs list error: ${err?.message ?? err}`);
    }

    const jobs = await this.hydrate(client, kept, input.descriptionFormat);
    this.logger.log(`Dover Jobs: ${jobs.length} jobs (board total ${total ?? '?'}${input.location ? `, location "${input.location}"` : ''})`);
    return new JobResponseDto(jobs);
  }

  /** Spec 5028/5030: the detail endpoint answers 404 once a job is gone. */
  async checkLiveness(job: LivenessJobRef): Promise<LivenessVerdict | null> {
    const id = stripJobIdPrefix(job.sourceJobId, 'doverjobs-')
      ?? (job.url.match(/jobs\.dover\.com\/[^/?#]+\/([0-9a-f-]{36})/i) ?? [])[1]
      ?? null;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return null;
    return checkAtsJobResource(doverJobsDetailUrl(id), job.url);
  }

  /**
   * A country location keeps jobs with any location in that ISO-2 country;
   * any other text matches location names; no location keeps everything.
   */
  private locationMatcher(location?: string | null): (locs: DoverJobsLocation[]) => boolean {
    const text = location?.trim();
    if (!text) return () => true;
    let iso2: string | null = null;
    try {
      const c = countryFromString(text);
      if (c !== Country.WORLDWIDE && c !== Country.US_CANADA) iso2 = getIndeedDomain(c).apiCountryCode.toUpperCase();
    } catch {
      iso2 = null;
    }
    if (iso2 && /^[A-Z]{2}$/.test(iso2)) {
      const code = iso2;
      return (locs) => locs.some((l) => (l.location_option?.country ?? '').toUpperCase() === code);
    }
    const needle = text.toLowerCase();
    return (locs) => locs.some((l) => `${l.name ?? ''} ${l.location_option?.display_name ?? ''}`.toLowerCase().includes(needle));
  }

  private async hydrate(
    client: ReturnType<typeof createHttpClient>,
    items: DoverJobsListItem[],
    format?: DescriptionFormat,
  ): Promise<JobPostDto[]> {
    const out: JobPostDto[] = [];
    for (let i = 0; i < items.length; i += DOVER_JOBS_DETAIL_CONCURRENCY) {
      if (i > 0) await randomSleep(DOVER_JOBS_DETAIL_BATCH_PAUSE_MS, DOVER_JOBS_DETAIL_BATCH_PAUSE_MS * 2);
      const batch = items.slice(i, i + DOVER_JOBS_DETAIL_CONCURRENCY);
      const details = await Promise.allSettled(batch.map((j) => client.get<DoverJobsDetail>(doverJobsDetailUrl(j.id))));
      batch.forEach((item, idx) => {
        const d = details[idx];
        const detail = d.status === 'fulfilled' ? d.value?.data ?? null : null;
        if (d.status === 'rejected') this.logger.warn(`Dover Jobs detail failed for ${item.id}: ${d.reason?.message ?? d.reason}`);
        try {
          const post = this.toJobPost({ ...item, ...(detail ?? {}) }, format);
          if (post) out.push(post);
        } catch (err: any) {
          this.logger.warn(`Error mapping Dover job ${item.id}: ${err?.message ?? err}`);
        }
      });
    }
    return out;
  }

  private toJobPost(job: DoverJobsDetail, format?: DescriptionFormat): JobPostDto | null {
    if (!job.id || !job.title) return null;
    const slug = job.client?.slug || 'company';
    const url = doverJobsPublicUrl(slug, job.id);

    const primary = (job.locations ?? []).find((l) => l.is_primary) ?? job.locations?.[0];
    const opt = primary?.location_option;
    const location = opt
      ? new LocationDto({ city: opt.city || null, state: opt.state || null, country: opt.country || null })
      : null;

    const raw = job.user_provided_description?.trim() || null;
    const description = raw
      ? format === DescriptionFormat.HTML ? raw
        : format === DescriptionFormat.MARKDOWN ? (markdownConverter(raw) ?? htmlToPlainText(raw))
          : htmlToPlainText(raw)
      : null;

    const comp = job.compensation;
    const compensation = comp && (comp.lower_bound != null || comp.upper_bound != null)
      ? new CompensationDto({
          minAmount: comp.lower_bound ?? null,
          maxAmount: comp.upper_bound ?? null,
          currency: comp.currency_code ?? undefined,
          interval: SALARY_INTERVALS[(comp.salary_range_type ?? '').toUpperCase()] ?? CompensationInterval.YEARLY,
        })
      : null;

    const jobType = job.employment_type ? EMPLOYMENT_TYPES[job.employment_type] : undefined;
    const posted = job.date_posted ? new Date(job.date_posted) : null;

    return new JobPostDto({
      id: `doverjobs-${job.id}`,
      title: job.title.trim(),
      companyName: job.client?.name?.trim() || null,
      companyLogo: job.client?.logo ?? null,
      jobUrl: url,
      applyUrl: url,
      location,
      description,
      compensation,
      datePosted: posted && !isNaN(posted.getTime()) ? posted.toISOString().split('T')[0] : null,
      isRemote: job.workplace_type === 'REMOTE',
      ...(job.workplace_type === 'HYBRID' ? { workFromHomeType: 'Hybrid' } : {}),
      jobType: jobType ? [jobType] : null,
      employmentType: job.employment_type ?? null,
      emails: extractEmails(description),
      site: Site.DOVER_JOBS,
    });
  }
}

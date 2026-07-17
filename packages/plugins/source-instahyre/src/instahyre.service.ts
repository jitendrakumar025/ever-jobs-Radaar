import { SourcePlugin } from '@ever-jobs/plugin';

import { Injectable, Logger } from '@nestjs/common';
import * as cheerio from 'cheerio';
import { fetch as impersonateFetch } from 'wreq-js';
import {
  IScraper,
  ScraperInputDto,
  JobResponseDto,
  JobPostDto,
  CompensationDto,
  DescriptionFormat,
  Site,
  getJobTypeFromString,
} from '@ever-jobs/models';
import {
  InstahyreException,
  markdownConverter,
  plainConverter,
  htmlToPlainText,
  extractEmails,
  parseLocationList,
  randomSleep,
} from '@ever-jobs/common';
import {
  INSTAHYRE_API_HEADERS,
  INSTAHYRE_HTML_HEADERS,
  INSTAHYRE_LIST_PAGE_SIZE,
  instahyreListUrl,
} from './instahyre.constants';
import { InstahyreJobPosting, InstahyreListJob, InstahyreListResponse } from './instahyre.types';

@SourcePlugin({
  site: Site.INSTAHYRE,
  name: 'Instahyre',
  category: 'job-board',
})
@Injectable()
export class InstahyreService implements IScraper {
  private readonly logger = new Logger(InstahyreService.name);

  // Two-stage, same shape as source-ycombinator / source-indeed's HTML
  // fallback: a real JSON list endpoint (paginated via `offset`, fixed
  // page size, `skills`/`jobLocations` as the search/location filters),
  // then one detail-page fetch per job for the full description (its
  // schema.org JobPosting JSON-LD block) — the list payload has no
  // description/salary/employment-type at all. Both stages need TLS/JA3
  // impersonation (see fetchImpersonated) since the whole domain sits
  // behind a Cloudflare managed challenge — confirmed live, a plain HTTP
  // client 403s unconditionally. See instahyre.constants.ts for the full
  // research writeup.
  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const resultsWanted = input.resultsWanted ?? 15;

    let listJobs: InstahyreListJob[];
    try {
      listJobs = await this.fetchList(input, resultsWanted);
    } catch (err: any) {
      this.logger.error(`Instahyre list fetch error: ${err.message}`);
      return new JobResponseDto([]);
    }

    if (listJobs.length === 0) {
      this.logger.log('Instahyre: no jobs in list response');
      return new JobResponseDto([]);
    }

    this.logger.log(`Instahyre: found ${listJobs.length} jobs, fetching details`);

    const details = await Promise.allSettled(listJobs.map((job) => this.fetchDetail(job)));

    const jobPosts: JobPostDto[] = [];
    listJobs.forEach((job, i) => {
      const outcome = details[i];
      const posting = outcome.status === 'fulfilled' ? outcome.value : null;
      if (outcome.status === 'rejected') {
        this.logger.warn(
          `Instahyre: detail fetch failed for job ${job.id}: ${outcome.reason?.message ?? outcome.reason}`,
        );
      }
      try {
        const post = this.processJob(job, posting, input.descriptionFormat);
        if (post) jobPosts.push(post);
      } catch (err: any) {
        this.logger.warn(`Instahyre: error processing job ${job.id}: ${err.message}`);
      }
    });

    return new JobResponseDto(jobPosts);
  }

  private async fetchList(input: ScraperInputDto, resultsWanted: number): Promise<InstahyreListJob[]> {
    const jobs: InstahyreListJob[] = [];
    let offset = 0;
    let totalCount = Infinity;
    const jobLocations = this.normalizeLocationFilter(input.location);

    while (jobs.length < resultsWanted && offset < totalCount) {
      const url = instahyreListUrl({
        offset,
        skills: input.searchTerm || undefined,
        jobLocations,
      });
      const body = await this.fetchImpersonated(url, INSTAHYRE_API_HEADERS);
      const data = JSON.parse(body) as InstahyreListResponse;
      const objects = data.objects ?? [];
      if (objects.length === 0) break;

      for (const job of objects) {
        if (job?.id != null && job?.title && job?.public_url) jobs.push(job);
      }

      totalCount = data.meta?.total_count ?? objects.length;
      offset += INSTAHYRE_LIST_PAGE_SIZE;
    }

    return jobs.slice(0, resultsWanted);
  }

  /**
   * `jobLocations` is a strict facet match against Instahyre's own
   * city/remote location tags, not a free-text filter — confirmed live
   * that `jobLocations=India` (the country-level default this repo's
   * callers pass for every India-focused site) returns zero results,
   * while a real city like `jobLocations=Bangalore` works. Instahyre is
   * India-only anyway, so treating the bare country name as "no location
   * filter" is correct, not a loss of precision.
   */
  private normalizeLocationFilter(location: string | undefined | null): string | undefined {
    if (!location) return undefined;
    const normalized = location.trim().toLowerCase();
    if (normalized === 'india' || normalized === 'in') return undefined;
    return location;
  }

  private async fetchDetail(job: InstahyreListJob): Promise<InstahyreJobPosting | null> {
    if (!job.public_url) return null;
    const html = await this.fetchImpersonated(job.public_url, INSTAHYRE_HTML_HEADERS);
    const $ = cheerio.load(html);

    let posting: InstahyreJobPosting | null = null;
    $('script[type="application/ld+json"]').each((_, el) => {
      if (posting) return;
      try {
        const data = JSON.parse($(el).html() ?? '');
        if (data['@type'] === 'JobPosting') posting = data;
      } catch {
        // Not every ld+json block on the page is a JobPosting — ignore parse failures on the ones that aren't.
      }
    });

    return posting;
  }

  /**
   * TLS/JA3 fingerprint impersonation (wreq-js), same technique as
   * source-indeed's HTML fallback — confirmed live that a plain HTTP
   * client gets Cloudflare's "Just a moment..." managed-challenge 403 on
   * every request, while chrome_120 impersonation gets a clean 200 (no
   * observed flakiness in direct testing, unlike Indeed's endpoint, but
   * kept a small retry since Cloudflare's behavior can vary over time).
   */
  private async fetchImpersonated(url: string, headers: Record<string, string>, maxAttempts = 3): Promise<string> {
    let lastStatus = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const res = await impersonateFetch(url, { browser: 'chrome_120', os: 'windows', headers });
      if (res.status === 200) return res.text();
      lastStatus = res.status;
      if (attempt < maxAttempts) {
        await randomSleep(1000, 3000);
      }
    }
    throw new InstahyreException(`HTTP ${lastStatus} after ${maxAttempts} attempts`);
  }

  private processJob(
    job: InstahyreListJob,
    posting: InstahyreJobPosting | null,
    format?: DescriptionFormat,
  ): JobPostDto | null {
    const title = (job.title ?? job.candidate_title ?? posting?.title ?? '').trim();
    if (!title || job.id == null || !job.public_url) return null;

    const employer = job.employer ?? null;
    const org = posting?.hiringOrganization ?? null;

    const descriptionHtml = posting?.description ?? null;
    const description = descriptionHtml ? this.formatHtml(descriptionHtml, format) : null;
    const plainText = descriptionHtml ? htmlToPlainText(descriptionHtml) : null;

    // Prefer the list's flat string ("Bangalore", "Work From Home") — it's
    // Instahyre's own canonical display value. The detail page's JSON-LD
    // `jobLocation` is only a fallback for when that's missing: confirmed
    // live that the two can genuinely disagree (one job listed as "Work
    // From Home" in the list had an unrelated physical office address in
    // its JSON-LD) — feeding both into parseLocationList at once produced
    // nonsense like "Work From Home; New York", so only one is used, never
    // both.
    const detailAddress = posting?.jobLocation?.[0]?.address ?? null;
    const detailLocationLabel = detailAddress
      ? [detailAddress.addressLocality, detailAddress.addressRegion].filter(Boolean).join(', ')
      : null;
    const { location, remoteMentioned } = parseLocationList([job.locations || detailLocationLabel]);

    // getJobTypeFromString only strips whitespace/hyphens, not underscores
    // — "FULL_TIME" needs the same underscore-to-space normalization
    // source-indeed applies before its schema.org employmentType lookup.
    const employmentType = posting?.employmentType ? posting.employmentType.replace(/_/g, ' ') : null;
    const jobType = employmentType ? getJobTypeFromString(employmentType) : null;

    const salary = posting?.baseSalary?.value;
    const compensation =
      salary && (salary.value != null || salary.minValue != null || salary.maxValue != null)
        ? new CompensationDto({
            minAmount: salary.minValue ?? salary.value ?? null,
            maxAmount: salary.maxValue ?? salary.value ?? null,
            currency: posting?.baseSalary?.currency ?? 'INR',
          })
        : null;

    return new JobPostDto({
      id: `ih-${job.id}`,
      title,
      companyName: org?.name ?? employer?.company_name ?? null,
      jobUrl: job.public_url,
      companyUrlDirect: org?.sameAs ?? null,
      location,
      description,
      ...(remoteMentioned ? { isRemote: true } : {}),
      ...(jobType ? { jobType: [jobType] } : {}),
      ...(compensation ? { compensation, salarySource: 'description' } : {}),
      ...(job.keywords && job.keywords.length > 0 ? { skills: job.keywords } : {}),
      datePosted: posting?.datePosted ?? null,
      companyLogo: org?.logo ?? employer?.profile_image_src ?? null,
      companyDescription: employer?.instahyre_note ?? employer?.company_tagline ?? null,
      companyNumEmployees: employer?.employee_count != null ? String(employer.employee_count) : null,
      emails: extractEmails(plainText),
      site: Site.INSTAHYRE,
    });
  }

  private formatHtml(html: string, format?: DescriptionFormat): string | null {
    if (format === DescriptionFormat.HTML) return html;
    if (format === DescriptionFormat.MARKDOWN) return markdownConverter(html) ?? html;
    return plainConverter(html) ?? htmlToPlainText(html);
  }
}
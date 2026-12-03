import { SourcePlugin } from '@ever-jobs/plugin';

import { Injectable, Logger } from '@nestjs/common';
import {
  IScraper,
  ScraperInputDto,
  JobResponseDto,
  JobPostDto,
  JobType,
  DescriptionFormat,
  Site,
  getJobTypeFromString,
} from '@ever-jobs/models';
import {
  createHttpClient,
  markdownConverter,
  plainConverter,
  htmlToPlainText,
  extractEmails,
  resolveCompensation,
  parseLocationList,
  randomSleep,
  INDIA_LOCATION_RE,
} from '@ever-jobs/common';
import {
  YC_HEADERS,
  YC_JSON_HEADERS,
  ycSearchUrl,
  ycDefaultListUrl,
  ycJobDetailUrl,
  ycCompanyUrl,
  ycLocationListUrl,
  ycLocationSlug,
  YC_JOBS_SITE_URL,
  YC_MAX_ROLE_PAGES,
} from './ycombinator.constants';
import {
  YcListJob,
  YcSearchResponse,
  YcDetailPageProps,
  YcListPageProps,
  YcInertiaPage,
  YcLocationPageProps,
  YcLocationPosting,
} from './ycombinator.types';

type HttpClient = ReturnType<typeof createHttpClient>;

/** `getJobTypeFromString` doesn't match a bare "Intern" (only "internship" and its aliases). */
function ycJobTypeFromString(raw: string | null | undefined): JobType | null {
  if (!raw) return null;
  if (raw.trim().toLowerCase() === 'intern') return JobType.INTERNSHIP;
  return getJobTypeFromString(raw);
}

@SourcePlugin({
  site: Site.YCOMBINATOR,
  name: 'Y Combinator',
  category: 'job-board',
})
@Injectable()
export class YCombinatorService implements IScraper {
  private readonly logger = new Logger(YCombinatorService.name);

  // Two list sources depending on whether a keyword is given, both plain
  // HTTP/JSON — no browser automation, no bot protection observed (confirmed
  // live). /jobs/search is capped at 30 results with no pagination; the
  // default /jobs SSR page returns a fixed ~27-job curated sample. Every
  // matched job then gets its own detail fetch (Promise.allSettled fan-out,
  // per CLAUDE.md) for the full description, salary range, equity, visa
  // sponsorship, and skills — none of which are present in the list payload.
  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const resultsWanted = input.resultsWanted ?? 15;
    const client = createHttpClient(input);

    // Spec 5037: without a keyword but with a location (e.g. "India"), read YC's location and role
    // pages instead of the ~27-job worldwide sample; fall back to that sample when they have nothing.
    const locationSlug = input.searchTerm ? null : ycLocationSlug(input.location);
    let listJobs: YcListJob[];
    try {
      if (input.searchTerm) listJobs = await this.fetchSearchList(client, input.searchTerm);
      else {
        listJobs = locationSlug ? await this.fetchLocationList(client, locationSlug) : [];
        if (listJobs.length === 0) listJobs = await this.fetchDefaultList(client);
      }
    } catch (err: any) {
      this.logger.error(`YCombinator list fetch error: ${err.message}`);
      return new JobResponseDto([]);
    }

    if (listJobs.length === 0) {
      this.logger.log('YCombinator: no jobs in list response');
      return new JobResponseDto([]);
    }

    const wanted = listJobs.slice(0, resultsWanted);
    this.logger.log(`YCombinator: found ${listJobs.length} jobs, fetching ${wanted.length} details`);

    const details = await Promise.allSettled(
      wanted.map((job) => this.fetchDetail(client, job)),
    );

    const jobPosts: JobPostDto[] = [];
    wanted.forEach((job, i) => {
      const detail = details[i];
      const detailProps = detail.status === 'fulfilled' ? detail.value : null;
      if (detail.status === 'rejected') {
        this.logger.warn(`YCombinator: detail fetch failed for job ${job.id}: ${detail.reason?.message ?? detail.reason}`);
      }
      try {
        const post = this.processJob(job, detailProps, input.descriptionFormat);
        if (post) jobPosts.push(post);
      } catch (err: any) {
        this.logger.warn(`YCombinator: error processing job ${job.id}: ${err.message}`);
      }
    });

    return new JobResponseDto(jobPosts);
  }

  private async fetchSearchList(client: HttpClient, searchTerm: string): Promise<YcListJob[]> {
    client.setHeaders(YC_JSON_HEADERS);
    const resp = await client.get<YcSearchResponse>(ycSearchUrl(searchTerm));
    return (resp.data?.jobs ?? []).filter((job): job is YcListJob => !!job?.id && !!job?.title);
  }

  private async fetchDefaultList(client: HttpClient): Promise<YcListJob[]> {
    client.setHeaders(YC_HEADERS);
    const resp = await client.get<string>(ycDefaultListUrl(), { responseType: 'text' });
    const page = this.extractInertiaPage<YcListPageProps>(this.toHtml(resp.data));
    const jobs = page?.props?.jobs ?? [];
    return jobs.filter((job): job is YcListJob => !!job?.id && !!job?.title);
  }

  /**
   * Spec 5037: postings from https://www.ycombinator.com/jobs/location/{slug} and the role pages it
   * links to (/jobs/role/{role}/{slug}), one page at a time with a short pause. For India, postings
   * that name India come first, since these pages also carry "Remote (US)" roles.
   */
  private async fetchLocationList(client: HttpClient, slug: string): Promise<YcListJob[]> {
    client.setHeaders(YC_HEADERS);
    const read = async (url: string): Promise<YcLocationPageProps | null> => {
      const resp = await client.get<string>(url, { responseType: 'text', validateStatus: () => true });
      if (resp.status !== 200) {
        this.logger.warn(`YCombinator: HTTP ${resp.status} for ${url}`);
        return null;
      }
      return this.extractInertiaPage<YcLocationPageProps>(this.toHtml(resp.data))?.props ?? null;
    };
    const first = await read(ycLocationListUrl(slug));
    if (!first) return [];
    const postings: YcLocationPosting[] = [...(first.jobPostings ?? [])];
    const rolePaths = (first.sidebarLinks ?? [])
      .map((link) => (Array.isArray(link) ? link[1] : null))
      .filter((path): path is string => typeof path === 'string' && path.startsWith('/jobs/role/') && path.endsWith(`/${slug}`))
      .slice(0, YC_MAX_ROLE_PAGES);
    for (const path of rolePaths) {
      await randomSleep(1000, 2000);
      postings.push(...((await read(`${YC_JOBS_SITE_URL}${path}`))?.jobPostings ?? []));
    }

    const seen = new Set<number>();
    const jobs: YcListJob[] = [];
    for (const p of postings) {
      if (p?.id == null || !p.title || seen.has(p.id)) continue;
      seen.add(p.id);
      jobs.push({
        id: p.id,
        title: p.title,
        jobType: p.type ?? null,
        location: p.location ?? null,
        salary: p.salaryRange || null,
        companyName: p.companyName ?? null,
        companySlug: p.companyUrl?.split('/companies/')[1]?.split(/[/?#]/)[0] ?? null,
        companyBatch: p.companyBatchName ?? null,
        companyOneLiner: p.companyOneLiner ?? null,
        companyLogoUrl: p.companyLogoUrl ?? null,
      });
    }
    this.logger.log(`YCombinator: ${jobs.length} jobs on ${1 + rolePaths.length} ${slug} pages`);
    if (slug !== 'india') return jobs;
    const inIndia = (job: YcListJob) => INDIA_LOCATION_RE.test(job.location ?? '') || /\bIN\b/.test(job.location ?? '');
    return [...jobs.filter(inIndia), ...jobs.filter((job) => !inIndia(job))];
  }

  private async fetchDetail(client: HttpClient, job: YcListJob): Promise<YcDetailPageProps | null> {
    if (job.id == null) return null;
    // fetchSearchList leaves `Accept: application/json` set on this shared
    // client — the detail page is a normal HTML/Inertia page and 406s
    // without a matching Accept header (confirmed live). Concurrent
    // fetchDetail calls all set the same target value, so this is safe
    // under the Promise.allSettled fan-out above.
    client.setHeaders(YC_HEADERS);
    const resp = await client.get<string>(ycJobDetailUrl(job.id), { responseType: 'text' });
    const page = this.extractInertiaPage<YcDetailPageProps>(this.toHtml(resp.data));
    return page?.props ?? null;
  }

  /**
   * Pull and decode the Inertia `data-page` payload. The attribute holds the
   * page's props as an HTML-escaped JSON string. Defensive: returns null on a
   * missing attribute or malformed JSON (never throws).
   */
  private extractInertiaPage<TProps>(html: string): YcInertiaPage<TProps> | null {
    if (!html) return null;
    const match = /\bdata-page="([^"]*)"/i.exec(html);
    if (!match) return null;
    try {
      return JSON.parse(this.htmlUnescape(match[1])) as YcInertiaPage<TProps>;
    } catch {
      return null;
    }
  }

  private htmlUnescape(value: string): string {
    return value
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&#x27;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  private processJob(
    job: YcListJob,
    detailProps: YcDetailPageProps | null,
    format?: DescriptionFormat,
  ): JobPostDto | null {
    const title = (job.title ?? detailProps?.job?.title ?? '').trim();
    if (!title || job.id == null) return null;

    const detail = detailProps?.job ?? null;
    const company = detailProps?.company ?? null;

    const descriptionHtml = detail?.descriptionHtml ?? null;
    const description = descriptionHtml ? this.formatHtml(descriptionHtml, format) : null;
    const plainText = descriptionHtml ? htmlToPlainText(descriptionHtml) : null;

    const { location, remoteMentioned } = parseLocationList([job.location, detail?.location]);

    const compensation = resolveCompensation({
      text: job.salary ?? detail?.salaryRange ?? null,
    });

    const jobType = this.mapJobTypes(job.jobType, detail?.jobType);

    const companyDescriptionHtml = company?.hiringDescriptionHtml ?? null;
    const companyDescription = companyDescriptionHtml
      ? htmlToPlainText(companyDescriptionHtml)
      : (company?.description ?? job.companyOneLiner ?? null);

    return new JobPostDto({
      id: `yc-${job.id}`,
      title,
      companyName: company?.name ?? job.companyName ?? null,
      jobUrl: ycJobDetailUrl(job.id),
      companyUrl: job.companySlug ? ycCompanyUrl(job.companySlug) : null,
      applyUrl: detailProps?.applyUrl ?? job.applyUrl ?? null,
      location,
      description,
      ...(remoteMentioned ? { isRemote: true } : {}),
      ...(jobType.length > 0 ? { jobType } : {}),
      ...(compensation ? { compensation, salarySource: 'description' } : {}),
      ...(detail?.skills && detail.skills.length > 0 ? { skills: detail.skills } : {}),
      ...(detail?.minExperience ? { experienceRange: detail.minExperience } : {}),
      companyLogo: job.companyLogoUrl ?? null,
      companyDescription,
      emails: extractEmails(plainText),
      site: Site.YCOMBINATOR,
    });
  }

  private mapJobTypes(listType: string | null | undefined, detailType: string | null | undefined): JobType[] {
    const seen = new Set<JobType>();
    const fromList = ycJobTypeFromString(listType);
    if (fromList) seen.add(fromList);
    const fromDetail = ycJobTypeFromString(detailType);
    if (fromDetail) seen.add(fromDetail);
    return [...seen];
  }

  private formatHtml(html: string, format?: DescriptionFormat): string | null {
    if (format === DescriptionFormat.HTML) return html;
    if (format === DescriptionFormat.MARKDOWN) return markdownConverter(html) ?? html;
    return plainConverter(html) ?? htmlToPlainText(html);
  }

  private toHtml(data: unknown): string {
    return typeof data === 'string' ? data : '';
  }
}
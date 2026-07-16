import { SourcePlugin } from '@ever-jobs/plugin';

import { Injectable, Logger } from '@nestjs/common';
import { withSession, Session } from 'wreq-js';
import {
  IScraper, ScraperInputDto, JobResponseDto, JobPostDto,
  DescriptionFormat, Country, Site, getGlassdoorUrl,
} from '@ever-jobs/models';
import {
  GlassdoorException, markdownConverter, plainConverter,
  extractEmails, randomSleep,
} from '@ever-jobs/common';
import { GLASSDOOR_HEADERS, FALLBACK_CSRF_TOKEN, GD_JOB_SEARCH_QUERY, GD_JOB_DETAIL_QUERY } from './glassdoor.constants';
import { parseCompensation, parseLocation, getCursorForPage } from './glassdoor.utils';

// Remote-jobs pseudo-location — Glassdoor represents "remote" as a real
// locationId/locationType pair rather than a boolean flag.
const REMOTE_LOCATION_ID = 11047;
const REMOTE_LOCATION_TYPE = 'STATE';

@SourcePlugin({
  site: Site.GLASSDOOR,
  name: 'Glassdoor',
  category: 'job-board',
})
@Injectable()
export class GlassdoorService implements IScraper {
  private readonly logger = new Logger(GlassdoorService.name);
  // /graph rate-limits by request velocity, not IP (confirmed live: a
  // proxy alone didn't fix a page-2 429, a longer delay did). Binary-
  // searched the safe floor between pages: 4-6s consistently 429'd,
  // 5-8s consistently didn't.
  private readonly delay = 5;
  private readonly bandDelay = 3;
  private readonly jobsPerPage = 30;

  // Two things had to be fixed together, not either alone:
  //   1. Request shape (ported from a working reference scraper, confirmed
  //      live by the user against this exact endpoint): the /graph payload
  //      must be an Apollo-batch JSON ARRAY (`[{...}]}`, response likewise
  //      an array — unwrap [0]); both `apollographql-client-name` and
  //      `-version` headers must be present.
  //   2. Transport — plain axios still gets 403 on the location-typeahead
  //      AJAX endpoint because it sits behind Cloudflare's TLS-fingerprint
  //      check, same as Indeed. wreq-js's chrome_120 impersonation clears
  //      that (confirmed live earlier: clean 200 with real content). A
  //      single withSession() call carries cookies across the location
  //      lookup and /graph calls.
  //
  // No CSRF token fetch: the page it used to live on (a real job-search
  // page's `"token":"…"` field) now 404s unconditionally — confirmed live,
  // 3 wasted retry attempts on every single scrape call. FALLBACK_CSRF_TOKEN
  // alone is accepted by /graph regardless, so the fetch was pure latency
  // with no effect on success rate.
  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const country = input.country ?? Country.USA;
    const baseUrl = getGlassdoorUrl(country);
    const resultsWanted = input.resultsWanted ?? 15;

    return withSession(
      (session) => this.scrapeWithSession(session, input, baseUrl, resultsWanted),
      { browser: 'chrome_120', os: 'windows', proxy: input.proxies?.[0], defaultHeaders: GLASSDOOR_HEADERS },
    );
  }

  private async scrapeWithSession(
    session: Session,
    input: ScraperInputDto,
    baseUrl: string,
    resultsWanted: number,
  ): Promise<JobResponseDto> {
    const csrfToken = FALLBACK_CSRF_TOKEN;

    const location = await this.resolveLocation(session, baseUrl, input.location, input.isRemote);
    if (!location) {
      this.logger.warn('Glassdoor: could not resolve location, aborting');
      return new JobResponseDto([]);
    }

    const jobList: JobPostDto[] = [];
    const seenIds = new Set<string>();
    let cursor: string | null = null;
    const rangeStart = 1 + Math.floor((input.offset ?? 0) / this.jobsPerPage);
    const rangeEnd = Math.min(rangeStart + Math.ceil(resultsWanted / this.jobsPerPage) + 1, rangeStart + 30);

    for (let page = rangeStart; page < rangeEnd && jobList.length < resultsWanted; page++) {
      this.logger.log(`Glassdoor: fetching page ${page}`);

      try {
        const { listings, nextCursor } = await this.fetchPage(session, baseUrl, csrfToken, input, location, page, cursor);
        if (listings.length === 0) break;

        const newJobviews: any[] = [];
        for (const listing of listings) {
          if (jobList.length + newJobviews.length >= resultsWanted) break;
          const jobview = listing?.jobview;
          const jobId = String(jobview?.job?.listingId ?? '');
          if (!jobview || !jobId || seenIds.has(jobId)) continue;
          seenIds.add(jobId);
          newJobviews.push(jobview);
        }

        const results = await Promise.allSettled(
          newJobviews.map((jobview) => this.mapJob(session, baseUrl, csrfToken, jobview, input.descriptionFormat)),
        );
        for (const result of results) {
          if (result.status === 'fulfilled' && result.value) {
            jobList.push(result.value);
          } else if (result.status === 'rejected') {
            this.logger.warn(`Glassdoor: error processing job: ${result.reason?.message ?? result.reason}`);
          }
        }

        cursor = nextCursor;
        if (!cursor) break;
        await randomSleep(this.delay * 1000, (this.delay + this.bandDelay) * 1000);
      } catch (err: any) {
        this.logger.error(`Glassdoor scrape error: ${err.message}`);
        break;
      }
    }

    return new JobResponseDto(jobList);
  }

  /**
   * TLS/JA3 impersonation meaningfully improves odds against Cloudflare but
   * is not deterministic — retry a few times with jitter before giving up.
   */
  private async fetchImpersonated(
    session: Session,
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
    maxAttempts = 3,
  ) {
    let lastStatus = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const res = await session.fetch(url, init);
      if (res.ok) return res;
      lastStatus = res.status;
      if (attempt < maxAttempts) {
        await randomSleep(2000, 5000);
      }
    }
    throw new GlassdoorException(`HTTP ${lastStatus} after ${maxAttempts} attempts`);
  }

  private async resolveLocation(
    session: Session,
    baseUrl: string,
    location: string | undefined,
    isRemote: boolean | undefined,
  ): Promise<{ id: number; type: string } | null> {
    if (!location || isRemote) {
      return { id: REMOTE_LOCATION_ID, type: REMOTE_LOCATION_TYPE };
    }

    try {
      const url = `${baseUrl}findPopularLocationAjax.htm?maxLocationsToReturn=10&term=${encodeURIComponent(location)}`;
      const resp = await this.fetchImpersonated(session, url);
      const items = await resp.json<any[]>();
      if (!Array.isArray(items) || items.length === 0) {
        this.logger.warn(`Glassdoor: location "${location}" not found`);
        return null;
      }
      const typeMap: Record<string, string> = { C: 'CITY', S: 'STATE', N: 'COUNTRY' };
      const type = typeMap[items[0].locationType] ?? items[0].locationType;
      return { id: Number(items[0].locationId), type };
    } catch (err: any) {
      this.logger.warn(`Glassdoor: location lookup failed: ${err.message}`);
      return null;
    }
  }

  private async postGraph(session: Session, baseUrl: string, csrfToken: string, payload: any[]): Promise<any> {
    const resp = await this.fetchImpersonated(session, `${baseUrl}graph`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'gd-csrf-token': csrfToken },
      body: JSON.stringify(payload),
    });
    const body = await resp.json<any>();
    return Array.isArray(body) ? body[0] : body;
  }

  private async fetchPage(
    session: Session,
    baseUrl: string,
    csrfToken: string,
    input: ScraperInputDto,
    location: { id: number; type: string },
    page: number,
    cursor: string | null,
  ): Promise<{ listings: any[]; nextCursor: string | null }> {
    const filterParams: any[] = [];
    if (input.easyApply) filterParams.push({ filterKey: 'applicationType', values: '1' });
    const fromAge = input.hoursOld ? Math.max(Math.floor(input.hoursOld / 24), 1) : undefined;
    if (fromAge) filterParams.push({ filterKey: 'fromAge', values: String(fromAge) });
    if (input.jobType) filterParams.push({ filterKey: 'jobType', values: input.jobType });

    const payload = [{
      operationName: 'JobSearchResultsQuery',
      variables: {
        excludeJobListingIds: [],
        filterParams,
        keyword: input.searchTerm ?? '',
        numJobsToShow: this.jobsPerPage,
        locationType: location.type,
        locationId: location.id,
        parameterUrlInput: `IL.0,12_I${location.type}${location.id}`,
        pageNumber: page,
        pageCursor: cursor,
        fromage: fromAge ?? null,
        sort: 'date',
      },
      query: GD_JOB_SEARCH_QUERY,
    }];

    const body = await this.postGraph(session, baseUrl, csrfToken, payload);
    const data = body?.data?.jobListings;
    if (!data) {
      // Distinct from "zero results": the request itself failed (bad
      // token, malformed query, etc). A GraphQL `errors` array on an
      // unrelated sibling field (Glassdoor's own jobsPageSeoData backend
      // has an independent DNS issue, confirmed live) does NOT mean the
      // job listings are invalid — only missing `data.jobListings` does.
      const errMsg = body?.errors?.[0]?.message ?? 'no data in response';
      throw new GlassdoorException(`Glassdoor GraphQL error: ${errMsg}`);
    }

    return {
      listings: data.jobListings ?? [],
      nextCursor: getCursorForPage(data.paginationCursors ?? [], page + 1),
    };
  }

  private async mapJob(
    session: Session,
    baseUrl: string,
    csrfToken: string,
    jobview: any,
    format?: DescriptionFormat,
  ): Promise<JobPostDto | null> {
    const header = jobview.header ?? {};
    const job = jobview.job ?? {};
    const overview = jobview.overview ?? {};

    const title = job.jobTitleText;
    if (!title) return null;

    const jobId = String(job.listingId);
    const jobUrl = `${baseUrl}job-listing/j?jl=${jobId}`;

    const isRemote = header.locationType === 'S' && header.locationName === 'Remote';
    const location = isRemote ? null : parseLocation(header.locationName ?? null);

    let description: string | null = null;
    try {
      description = await this.fetchDescription(session, baseUrl, csrfToken, jobId);
    } catch {
      // A missing description shouldn't drop the whole job listing.
    }
    if (description) {
      if (format === DescriptionFormat.MARKDOWN) {
        description = markdownConverter(description) ?? description;
      } else if (format === DescriptionFormat.PLAIN) {
        description = plainConverter(description) ?? description;
      }
    }

    const datePosted = header.ageInDays != null
      ? new Date(Date.now() - header.ageInDays * 86400000).toISOString().split('T')[0]
      : null;

    return new JobPostDto({
      id: `gd-${jobId}`,
      title,
      companyName: header.employerNameFromSearch ?? overview.shortName ?? null,
      jobUrl,
      location,
      compensation: parseCompensation(header),
      datePosted,
      isRemote,
      description,
      emails: extractEmails(description),
      companyLogo: overview.squareLogoUrl ?? null,
      listingType: header.adOrderSponsorshipLevel ? header.adOrderSponsorshipLevel.toLowerCase() : null,
      site: Site.GLASSDOOR,
    });
  }

  private async fetchDescription(session: Session, baseUrl: string, csrfToken: string, jobId: string): Promise<string | null> {
    const payload = [{
      operationName: 'JobDetailQuery',
      variables: { jl: Number(jobId), queryString: 'q', pageTypeEnum: 'SERP' },
      query: GD_JOB_DETAIL_QUERY,
    }];

    const body = await this.postGraph(session, baseUrl, csrfToken, payload);
    return body?.data?.jobview?.job?.description ?? null;
  }
}
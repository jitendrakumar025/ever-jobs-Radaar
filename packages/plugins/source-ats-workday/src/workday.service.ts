import { SourcePlugin } from '@ever-jobs/plugin';

import { Injectable, Logger } from '@nestjs/common';
import {
  IScraper,
  ScraperInputDto,
  JobResponseDto,
  JobPostDto,
  LocationDto,
  CompensationDto,
  Site,
  DescriptionFormat,
  JobType,
  type LivenessJobRef,
  type LivenessVerdict,
} from '@ever-jobs/models';
import {
  createHttpClient,
  htmlToPlainText,
  markdownConverter,
  extractEmails,
  parseLocationList,
  regionNameFromCode,
  randomSleep,
  salaryToCompensation,
} from '@ever-jobs/common';
import {
  WORKDAY_HEADERS,
  WORKDAY_PAGE_SIZE,
  WORKDAY_DETAIL_CONCURRENCY,
  parseWorkdaySlug,
  buildWorkdayUrl,
  buildWorkdayDetailUrl,
  parseWorkdayPostedOn,
  isWorkdayUnavailablePage,
  cleanWorkdayOrgName,
  workdayDetailApiFromJobUrl,
  findCountryFacet,
  findInternFacet,
  planWorkdaySweep,
  workdayCountryName,
  WorkdayFacet,
  WorkdayTenantPlan,
  WORKDAY_SWEEP_CYCLE_MS,
  WORKDAY_SWEEP_PROBE_CONCURRENCY,
  WORKDAY_SWEEP_SCRAPE_CONCURRENCY,
} from './workday.constants';
import { WORKDAY_TENANTS } from './workday-tenants';
import {
  WorkdayJobDetail,
  WorkdayJobListItem,
  WorkdaySearchResponse,
} from './workday.types';

@SourcePlugin({
  site: Site.WORKDAY,
  name: 'Workday',
  category: 'ats',
  isAts: true,
})
@Injectable()
export class WorkdayService implements IScraper {
  private readonly logger = new Logger(WorkdayService.name);

  /**
   * Spec 5028: job-by-path check through the CXS detail API, derived from the
   * public job URL alone (no tenant slug needed):
   *   https://{c}.wd{N}.myworkdayjobs.com/[locale/]{site}/job/…
   *   → https://{c}.wd{N}.myworkdayjobs.com/wday/cxs/{c}/{site}/job/…
   * Verified 2026-11-07 on salesforce/wd12: an open job returns 200 JSON with
   * `jobPostingInfo`; an unknown job returns 404 JSON; a maintenance window
   * returns 200 HTML, which is reported as `uncertain`, never active.
   */
  async checkLiveness(job: LivenessJobRef): Promise<LivenessVerdict | null> {
    const apiUrl = workdayDetailApiFromJobUrl(job.url);
    if (!apiUrl) return null;
    const checkedAt = new Date().toISOString();
    try {
      const client = createHttpClient({ timeout: 20 });
      client.setHeaders(WORKDAY_HEADERS);
      const res = await client.get(apiUrl, { validateStatus: () => true });
      const status = res.status;
      if (status === 404 || status === 410) return { url: job.url, result: 'expired', code: 'ats_not_found', httpStatus: status, checkedAt };
      if (status >= 200 && status < 300) {
        if (isWorkdayUnavailablePage(res.data)) return { url: job.url, result: 'uncertain', code: 'service_unavailable', httpStatus: status, checkedAt };
        const info = (res.data as WorkdayJobDetail | undefined)?.jobPostingInfo;
        if (!info) return { url: job.url, result: 'uncertain', code: 'http_error', httpStatus: status, checkedAt };
        // Still published but closed to applications: not proof it is gone.
        if (info.canApply === false) return { url: job.url, result: 'uncertain', code: 'no_apply_control', httpStatus: status, checkedAt };
        return { url: job.url, result: 'active', code: 'ats_listed', httpStatus: status, checkedAt };
      }
      if (status === 403 || status === 429) return { url: job.url, result: 'uncertain', code: 'access_blocked', httpStatus: status, checkedAt };
      return { url: job.url, result: 'uncertain', code: 'http_error', httpStatus: status, checkedAt };
    } catch {
      return { url: job.url, result: 'uncertain', code: 'fetch_failed', checkedAt };
    }
  }

  /**
   * Modes (Spec 5029):
   * - `companySlug` set: scrape that tenant; if `location` names a country,
   *   restrict to it with the tenant's own country facet.
   * - no `companySlug` but a country `location` (e.g. "India"): sweep every
   *   tenant in `WORKDAY_TENANTS` for that country and share `resultsWanted`
   *   fairly between them.
   * - neither: nothing (refuse to scrape every Workday tenant worldwide).
   */
  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const country = workdayCountryName(input.location);
    const client = createHttpClient({ proxies: input.proxies, caCert: input.caCert, timeout: input.requestTimeout });
    client.setHeaders(WORKDAY_HEADERS);
    const resultsWanted = input.resultsWanted ?? 100;
    // Spec 5033: an internship request adds each tenant's intern facet.
    const internship = input.jobType === JobType.INTERNSHIP;
    const tag = (jobs: JobPostDto[]) => {
      if (internship) for (const j of jobs) j.jobType = [JobType.INTERNSHIP];
      return new JobResponseDto(jobs);
    };

    if (input.companySlug) {
      if (!country && !internship) {
        return new JobResponseDto(await this.scrapeTenant(client, input.companySlug, resultsWanted, {}, input.descriptionFormat));
      }
      const probe = await this.probeCountry(client, input.companySlug, country, { internship });
      if (probe.outcome !== 'ok') {
        this.logger.log(`Workday ${input.companySlug}: no ${internship ? 'intern ' : ''}openings${country ? ` in ${country}` : ''} (${probe.outcome})`);
        return new JobResponseDto([]);
      }
      return tag(await this.scrapeTenant(client, input.companySlug, resultsWanted, probe.appliedFacets, input.descriptionFormat));
    }

    if (!country) {
      this.logger.warn('Workday: no companySlug and no country location; pass e.g. location="India" for the multi-tenant sweep');
      return new JobResponseDto([]);
    }
    return tag(await this.sweepCountry(client, country, resultsWanted, input.descriptionFormat, internship));
  }

  /**
   * One request per tenant: is it up, does the site exist, how many openings
   * in `country` (null = anywhere)? With `internship`, one more request finds
   * the intern facet under that country filter; tenants without one are 'none'.
   */
  async probeCountry(
    client: ReturnType<typeof createHttpClient>,
    slug: string,
    country: string | null,
    opts: { internship?: boolean } = {},
  ): Promise<{ outcome: 'ok' | 'none' | 'unavailable' | 'not_found' | 'error'; appliedFacets: Record<string, string[]>; count: number }> {
    const { company, wdNumber, site } = parseWorkdaySlug(slug);
    const url = buildWorkdayUrl(company, wdNumber, site);
    const none = { outcome: 'none' as const, appliedFacets: {}, count: 0 };
    try {
      const ask = () => client.post(url, { appliedFacets: {}, limit: 1, offset: 0, searchText: '' }, { validateStatus: () => true });
      let res = await ask();
      // Spec 5037: Workday rate-limits bursts (HTTP 429). Wait and ask once more rather than skip the tenant this cycle.
      if (res.status === 429) {
        await randomSleep(5000, 10000);
        res = await ask();
      }
      if (res.status === 404 || res.status === 422) return { outcome: 'not_found', appliedFacets: {}, count: 0 };
      if (res.status !== 200) return { outcome: 'error', appliedFacets: {}, count: 0 };
      if (isWorkdayUnavailablePage(res.data)) return { outcome: 'unavailable', appliedFacets: {}, count: 0 };
      let facets = (res.data as { facets?: WorkdayFacet[] })?.facets;
      let applied: Record<string, string[]> = {};
      let count = (res.data as { total?: number })?.total ?? 0;
      if (country) {
        const facet = findCountryFacet(facets, country);
        if (!facet || facet.count <= 0) return none;
        applied = facet.appliedFacets;
        count = facet.count;
      }
      if (!opts.internship) return { outcome: 'ok', appliedFacets: applied, count };

      if (country) {
        const filtered = await client.post(url, { appliedFacets: applied, limit: 1, offset: 0, searchText: '' }, { validateStatus: () => true });
        if (filtered.status !== 200 || isWorkdayUnavailablePage(filtered.data)) return { outcome: 'error', appliedFacets: {}, count: 0 };
        facets = (filtered.data as { facets?: WorkdayFacet[] })?.facets;
      }
      const intern = findInternFacet(facets);
      if (!intern || intern.count <= 0) return none;
      return { outcome: 'ok', appliedFacets: { ...applied, ...intern.appliedFacets }, count: intern.count };
    } catch {
      return { outcome: 'error', appliedFacets: {}, count: 0 };
    }
  }

  /** Country sweep over the tenant registry: probe all, share the budget fairly, scrape. */
  private async sweepCountry(
    client: ReturnType<typeof createHttpClient>,
    country: string,
    resultsWanted: number,
    format?: DescriptionFormat,
    internship = false,
  ): Promise<JobPostDto[]> {
    const probes: Array<{ slug: string; outcome: string; appliedFacets: Record<string, string[]>; count: number }> = [];
    let next = 0;
    await Promise.allSettled(Array.from({ length: WORKDAY_SWEEP_PROBE_CONCURRENCY }, async () => {
      while (next < WORKDAY_TENANTS.length) {
        const { slug } = WORKDAY_TENANTS[next++];
        probes.push({ slug, ...(await this.probeCountry(client, slug, country, { internship })) });
      }
    }));
    const tally = probes.reduce<Record<string, number>>((m, p) => ((m[p.outcome] = (m[p.outcome] ?? 0) + 1), m), {});
    const ok = probes.filter((p) => p.outcome === 'ok');
    this.logger.log(`Workday ${country}${internship ? ' internship' : ''} sweep: ${WORKDAY_TENANTS.length} tenants ${JSON.stringify(tally)}; ${ok.reduce((a, p) => a + p.count, 0)} openings`);
    if (tally.unavailable) this.logger.warn(`Workday ${country} sweep: ${tally.unavailable} tenants in maintenance, skipped this run`);

    // Spec 5037: newest jobs plus a window over older ones that moves on every cycle, so
    // successive sweeps reach different jobs instead of the same newest page.
    const cycle = Math.floor(Date.now() / WORKDAY_SWEEP_CYCLE_MS);
    const plans = planWorkdaySweep(ok.map((p) => ({ slug: p.slug, count: p.count })), resultsWanted, cycle);
    const jobs: JobPostDto[] = [];
    const work = ok.filter((p) => plans.has(p.slug));
    let w = 0;
    await Promise.allSettled(Array.from({ length: WORKDAY_SWEEP_SCRAPE_CONCURRENCY }, async () => {
      while (w < work.length) {
        const p = work[w++];
        const plan = plans.get(p.slug)!;
        try {
          jobs.push(...(await this.scrapeTenant(client, p.slug, plan.fresh + plan.size, p.appliedFacets, format, plan)));
        } catch (err: any) {
          this.logger.warn(`Workday sweep: ${p.slug} failed: ${err?.message ?? err}`);
        }
      }
    }));
    return jobs;
  }

  /**
   * List (optionally facet-filtered) + detail-enrich one tenant: up to `cap` jobs from the top of
   * the list, or, with a sweep `plan` (Spec 5037), its newest jobs plus its rotating window.
   */
  private async scrapeTenant(
    client: ReturnType<typeof createHttpClient>,
    companySlug: string,
    cap: number,
    appliedFacets: Record<string, string[]>,
    format?: DescriptionFormat,
    plan?: WorkdayTenantPlan,
  ): Promise<JobPostDto[]> {
    const { company, wdNumber, site } = parseWorkdaySlug(companySlug);
    const apiUrl = buildWorkdayUrl(company, wdNumber, site);
    const listingsToEnrich: WorkdayJobListItem[] = [];
    const seen = new Set<string>();

    // [offset, count] ranges to list. A window that runs past the end wraps back to just after the newest jobs.
    const ranges: Array<[number, number]> = [];
    if (!plan) {
      ranges.push([0, cap]);
    } else {
      ranges.push([0, plan.fresh]);
      const first = Math.min(plan.size, Math.max(0, plan.end - plan.start));
      ranges.push([plan.start, first]);
      if (plan.size > first) ranges.push([plan.fresh, plan.size - first]);
    }

    try {
      this.logger.log(`Fetching Workday jobs for ${company} (wd${wdNumber}/${site})` +
        (plan ? `: newest ${plan.fresh}, ${plan.size} from offset ${plan.start} of ${plan.end}` : ''));
      for (const [from, count] of ranges) {
        if (count <= 0) continue;
        const { listings, stop } = await this.listRange(client, apiUrl, appliedFacets, from, count, company, wdNumber);
        for (const listing of listings) {
          const key = listing.externalPath ?? listing.title ?? '';
          if (key && seen.has(key)) continue;
          if (key) seen.add(key);
          listingsToEnrich.push(listing);
        }
        if (stop) break;
      }
    } catch (err: any) {
      this.logger.error(`Workday scrape error for ${company}: ${err.message}`);
    }

    return (await this.buildResponse(
      client,
      listingsToEnrich,
      company,
      wdNumber,
      site,
      format,
    )).jobs;
  }

  /**
   * Up to `count` listings from `from`, a page (at most WORKDAY_PAGE_SIZE) at a time with a pause
   * between pages. `stop`: the tenant is in maintenance, so later ranges are not worth asking for.
   */
  private async listRange(
    client: ReturnType<typeof createHttpClient>,
    apiUrl: string,
    appliedFacets: Record<string, string[]>,
    from: number,
    count: number,
    company: string,
    wdNumber: string,
  ): Promise<{ listings: WorkdayJobListItem[]; stop: boolean }> {
    const out: WorkdayJobListItem[] = [];
    let offset = from;
    while (out.length < count) {
      const limit = Math.min(WORKDAY_PAGE_SIZE, count - out.length);
      const response = await client.post(apiUrl, { appliedFacets, limit, offset, searchText: '' });
      // Workday answers HTTP 200 with an HTML "Workday is currently
      // unavailable." page during its weekend maintenance windows (seen
      // 2026-11-07 on wd1/wd5 while wd12 was up). Say so instead of
      // silently reporting an empty board.
      if (isWorkdayUnavailablePage(response.data)) {
        this.logger.warn(`Workday ${company} (wd${wdNumber}) is unavailable (maintenance page); returning the jobs collected so far`);
        return { listings: out, stop: true };
      }
      const data: WorkdaySearchResponse = response.data ?? {};
      const listings = data.jobPostings ?? [];
      if (listings.length === 0) break;

      this.logger.log(
        `Workday: fetched ${listings.length} jobs at offset ${offset} for ${company}` +
        `${data.total ? ` (total: ${data.total})` : ''}`,
      );
      out.push(...listings.slice(0, count - out.length));
      offset += listings.length;

      // A short page means the end of the list.
      if (listings.length < limit) break;
      // Respect rate limiting
      await randomSleep(1000, 2000);
    }
    return { listings: out, stop: false };
  }

  private async buildResponse(
    client: ReturnType<typeof createHttpClient>,
    listings: WorkdayJobListItem[],
    company: string,
    wdNumber: string,
    site: string,
    format?: DescriptionFormat,
  ): Promise<JobResponseDto> {
    const details = await this.fetchDetails(client, listings, company, wdNumber, site);
    const jobPosts = listings
      .map((listing, index) => {
        try {
          return this.processListing(
            listing,
            details[index] ?? null,
            company,
            wdNumber,
            site,
            format,
          );
        } catch (err: any) {
          this.logger.warn(`Error processing Workday listing: ${err.message}`);
          return null;
        }
      })
      .filter((post): post is JobPostDto => post !== null);

    this.logger.log(`Workday total: ${jobPosts.length} jobs for ${company}`);
    return new JobResponseDto(jobPosts);
  }

  private async fetchDetails(
    client: ReturnType<typeof createHttpClient>,
    listings: WorkdayJobListItem[],
    company: string,
    wdNumber: string,
    site: string,
  ): Promise<Array<WorkdayJobDetail | null>> {
    const details: Array<WorkdayJobDetail | null> = [];

    for (let index = 0; index < listings.length; index += WORKDAY_DETAIL_CONCURRENCY) {
      const batch = listings.slice(index, index + WORKDAY_DETAIL_CONCURRENCY);
      const settled = await Promise.allSettled(
        batch.map(async (listing): Promise<WorkdayJobDetail | null> => {
          if (!listing.externalPath) return null;
          const url = buildWorkdayDetailUrl(company, wdNumber, site, listing.externalPath);
          const response = await client.get(url);
          return (response.data as WorkdayJobDetail | undefined) ?? null;
        }),
      );

      settled.forEach((result, batchIndex) => {
        if (result.status === 'fulfilled') {
          details.push(result.value);
          return;
        }
        const listing = batch[batchIndex];
        this.logger.warn(
          `Workday detail failed for ${listing.externalPath ?? listing.title ?? 'unknown job'}: ${result.reason?.message ?? result.reason}`,
        );
        details.push(null);
      });
    }

    return details;
  }

  private processListing(
    listing: WorkdayJobListItem,
    detail: WorkdayJobDetail | null,
    company: string,
    wdNumber: string,
    site: string,
    format?: DescriptionFormat,
  ): JobPostDto | null {
    const title = listing.title;
    if (!title) return null;
    const info = detail?.jobPostingInfo;
    const hiringOrganizationName = detail?.hiringOrganization?.name;
    // Workday prefixes the legal entity with its internal code
    // ("100 Salesforce, Inc."); drop a leading numeric code.
    const companyName = hiringOrganizationName?.trim()
      ? cleanWorkdayOrgName(hiringOrganizationName)
      : company;

    // Extract job path for URL construction
    const externalPath = listing.externalPath ?? '';
    const summaryJobUrl = externalPath
      ? `https://${company}.wd${wdNumber}.myworkdayjobs.com${externalPath.startsWith('/') ? '' : '/'}${externalPath}`
      : `https://${company}.wd${wdNumber}.myworkdayjobs.com/en-US/${site}/details/${encodeURIComponent(title)}`;
    const jobUrl = info?.externalUrl ?? summaryJobUrl;

    const description = this.formatDescription(info?.jobDescription, format);

    // Location: route every label (primary + additional + summary) through the
    // shared parser so multi-location postings are split, then fold in the
    // requisition's ISO-2 country code when the US-only parser left it bare.
    // `locationsText` is sometimes a bare "N Locations" count rather than a
    // place; drop it so the parser doesn't treat the count as a location.
    const summaryText = listing.locationsText?.trim();
    const locationLabels = [
      info?.location,
      ...(info?.additionalLocations ?? []),
      summaryText && !/^\d+\s+locations?$/i.test(summaryText) ? summaryText : null,
    ];
    const parsedLocations = parseLocationList(locationLabels);
    const location = this.applyCountry(
      parsedLocations.location,
      info?.jobRequisitionLocation?.country?.alpha2Code,
    );

    // Remote detection: Workday's remoteType enum, plus the parsed labels.
    const remoteType = [info?.remoteType, listing.remoteType]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    const isRemote =
      remoteType.includes('remote') || parsedLocations.remoteMentioned;

    // workFromHomeType: prefer Workday's structured remoteType, else parsed labels.
    const workFromHomeType =
      this.workFromHomeTypeFromRemoteType(info?.remoteType ?? listing.remoteType) ??
      parsedLocations.workFromHomeType;

    // Date: prefer the absolute startDate (drift-free), fall back to the
    // relative postedOn label. Both go through the validated ISO/relative parser.
    const datePosted =
      parseWorkdayPostedOn(info?.startDate) ??
      parseWorkdayPostedOn(info?.postedOn ?? listing.postedOn);

    // Compensation: Workday CXS has no structured pay field; recover the
    // pay-transparency range from the description body text.
    const compensation = this.extractCompensationFromText(info?.jobDescription);

    // Extract subtitle info (often contains category/department)
    const subtitleTexts = listing.subtitles
      ?.flatMap((sub) => sub.instances?.map((i) => i.text) ?? [])
      .filter(Boolean) ?? [];

    // Extract job ID from externalPath (e.g., "/job/123456")
    const jobIdMatch = externalPath.match(/\/(\d+)(?:\/|$)/);
    const atsId = info?.jobReqId ?? jobIdMatch?.[1] ?? (externalPath || null);

    return new JobPostDto({
      id: `wd-${company}-${atsId ?? title.replace(/\s+/g, '-').toLowerCase()}`,
      title,
      companyName,
      jobUrl,
      location,
      description,
      compensation,
      datePosted,
      emails: extractEmails(description),
      isRemote,
      ...(workFromHomeType ? { workFromHomeType } : {}),
      site: Site.WORKDAY,
      // ATS-specific fields
      atsId,
      atsType: 'workday',
      department: info?.jobFamily?.[0]?.name ?? subtitleTexts[0] ?? null,
      employmentType: info?.timeType ?? info?.workerSubType ?? null,
    });
  }

  private formatDescription(
    html?: string | null,
    format?: DescriptionFormat,
  ): string | null {
    if (!html?.trim()) return null;
    if (format === DescriptionFormat.HTML) return html;
    if (format === DescriptionFormat.MARKDOWN) return markdownConverter(html);
    return htmlToPlainText(html);
  }

  /**
   * Fold the requisition's ISO-2 country code into the parsed location when the
   * (US-only) parser did not already derive a country. Uses the runtime CLDR
   * table via `regionNameFromCode`, mirroring the Lever/Greenhouse passes.
   */
  private applyCountry(
    location: LocationDto | null,
    countryCode: string | null | undefined,
  ): LocationDto | null {
    const country = regionNameFromCode(countryCode);
    if (!country) return location;
    if (!location) return new LocationDto({ country });
    if (location.country) return location;
    return new LocationDto({ ...location, country });
  }

  /**
   * Map Workday's free-text `remoteType` ("Hybrid", "Fully Remote",
   * "Remote Eligible", "Field/Customer Site") to a work-from-home label.
   * On-site values (e.g. "Field/Customer Site") resolve to null.
   */
  private workFromHomeTypeFromRemoteType(
    remoteType: string | null | undefined,
  ): string | null {
    const value = remoteType?.toLowerCase() ?? '';
    if (value.includes('hybrid')) return 'Hybrid';
    if (value.includes('remote')) return 'Remote';
    return null;
  }

  /**
   * Workday CXS exposes no structured pay field, so recover a pay-transparency
   * salary range from the description body text via the shared `extractSalary`,
   * honoring the real interval (yearly/hourly) rather than coercing.
   */
  private extractCompensationFromText(
    html?: string | null,
  ): CompensationDto | null {
    const text = html?.trim() ? htmlToPlainText(html) : null;
    return salaryToCompensation(text);
  }
}

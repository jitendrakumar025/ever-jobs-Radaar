import { SourcePlugin } from '@ever-jobs/plugin';
import { Injectable, Logger } from '@nestjs/common';
import {
  IScraper,
  ScraperInputDto,
  JobResponseDto,
  JobPostDto,
  JobType,
  Site,
  getJobTypeFromString,
} from '@ever-jobs/models';
import {
  createHttpClient,
  extractEmails,
  parseLocationList,
  randomSleep,
  resolveCompensation,
} from '@ever-jobs/common';
import {
  WELLFOUND_BASE_URL,
  WELLFOUND_CYCLE_MS,
  WELLFOUND_DEFAULT_PAGE_COUNT,
  WELLFOUND_DELAY_MAX,
  WELLFOUND_DELAY_MIN,
  WELLFOUND_HEADERS,
  WELLFOUND_JOBS_PER_PAGE,
  WELLFOUND_MAX_AGE_DAYS,
  WELLFOUND_MAX_PAGES_PER_RUN,
  wellfoundLocationSlug,
  wellfoundLocationUrl,
} from './wellfound.constants';
import {
  WellfoundApolloState,
  WellfoundListing,
  WellfoundPage,
  WellfoundSearchResults,
  WellfoundStartup,
} from './wellfound.types';

/**
 * Wellfound (formerly AngelList Talent), Spec 5037.
 *
 * Reads the public location pages (`/location/india?page=N`) with plain HTTP. Each page embeds
 * its Apollo cache in `__NEXT_DATA__`: 20 companies (`StartupResult`) with up to 3 job listings
 * each (`JobListingSearchResult`, full markdown description included), and the location's page
 * count. A location needs `input.location`; there is no worldwide crawl.
 *
 * Gentle by design: `resultsWanted` becomes a few pages per scrape, 3–7 s apart, and the page
 * window moves on every cycle (2 h), so the whole location is covered over successive scrapes
 * instead of re-reading page 1. A block or challenge page (non-200, no `__NEXT_DATA__`) ends the
 * scrape with what was read so far; it is never retried around.
 *
 * Replaces the 2026-05 Playwright version, which loaded the global `/jobs` page and found no
 * listings after Wellfound changed its page data.
 */
@SourcePlugin({
  site: Site.WELLFOUND,
  name: 'Wellfound',
  category: 'niche',
})
@Injectable()
export class WellfoundService implements IScraper {
  private readonly logger = new Logger(WellfoundService.name);

  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const slug = wellfoundLocationSlug(input.location);
    if (!slug) {
      this.logger.warn('Wellfound: no location given; pass e.g. location="India" (location pages only)');
      return new JobResponseDto([]);
    }
    const resultsWanted = input.resultsWanted ?? 15;
    const pagesWanted = Math.min(WELLFOUND_MAX_PAGES_PER_RUN, Math.max(1, Math.ceil(resultsWanted / WELLFOUND_JOBS_PER_PAGE)));
    const client = createHttpClient({ proxies: input.proxies, caCert: input.caCert, requestTimeout: input.requestTimeout ?? 30 });
    client.setHeaders(WELLFOUND_HEADERS);

    const cycle = Math.floor(Date.now() / WELLFOUND_CYCLE_MS);
    let pageCount = WELLFOUND_DEFAULT_PAGE_COUNT;
    let pages = rotatingPages(cycle, pagesWanted, pageCount);
    const term = input.searchTerm?.trim().toLowerCase() ?? '';
    const internship = input.jobType === JobType.INTERNSHIP;
    const maxAgeMs = (input.hoursOld ? input.hoursOld * 3600 : WELLFOUND_MAX_AGE_DAYS * 86400) * 1000;
    const oldest = new Date(Date.now() - maxAgeMs).toISOString().split('T')[0];
    let stale = 0;
    const jobs: JobPostDto[] = [];
    const seen = new Set<string>();

    for (let i = 0; i < pages.length && jobs.length < resultsWanted; i++) {
      if (i > 0) await randomSleep(WELLFOUND_DELAY_MIN, WELLFOUND_DELAY_MAX);
      const url = wellfoundLocationUrl(slug, pages[i]);
      let page: WellfoundPage | null;
      try {
        const res = await client.get<string>(url, { responseType: 'text', validateStatus: () => true });
        if (res.status !== 200) {
          this.logger.warn(`Wellfound: HTTP ${res.status} for ${url}; stopping this scrape`);
          break;
        }
        page = parseWellfoundPage(typeof res.data === 'string' ? res.data : String(res.data ?? ''));
      } catch (err: any) {
        this.logger.warn(`Wellfound: ${url} failed (${err?.message ?? err}); stopping this scrape`);
        break;
      }
      if (!page) {
        this.logger.warn(`Wellfound: no page data at ${url} (blocked or changed); stopping this scrape`);
        break;
      }
      // The window was planned on the default page count; re-plan once the real one is known.
      if (i === 0 && page.pageCount && page.pageCount !== pageCount) {
        pageCount = page.pageCount;
        const replanned = rotatingPages(cycle, pagesWanted, pageCount);
        if (replanned[0] !== pages[0]) {
          pages = replanned;
          i = -1; // read the re-planned window from its first page
          continue;
        }
        pages = replanned;
      }
      this.logger.log(`Wellfound: page ${pages[i]}/${pageCount} of ${slug}: ${page.jobs.length} listings` +
        (page.totalJobCount ? ` (${page.totalJobCount} jobs in all)` : ''));

      for (const { listing, startup } of page.jobs) {
        if (jobs.length >= resultsWanted) break;
        const post = mapListing(listing, startup);
        if (!post || seen.has(post.id!)) continue;
        if (post.datePosted && post.datePosted < oldest) { stale++; continue; }
        if (term && !post.title.toLowerCase().includes(term)) continue;
        if (internship && !post.jobType?.includes(JobType.INTERNSHIP)) continue;
        seen.add(post.id!);
        jobs.push(post);
      }
    }

    this.logger.log(`Wellfound: ${jobs.length} jobs for ${slug}${stale ? ` (${stale} older than ${oldest} skipped)` : ''}`);
    return new JobResponseDto(jobs);
  }
}

/** `count` consecutive pages starting where this cycle's window begins, wrapping at `pageCount`. */
export function rotatingPages(cycle: number, count: number, pageCount: number): number[] {
  const total = Math.max(1, pageCount);
  const n = Math.min(Math.max(1, count), total);
  const start = (cycle * n) % total;
  return Array.from({ length: n }, (_, i) => ((start + i) % total) + 1);
}

/** Listings with their company from one location page, or null when the page carries no Wellfound data. */
export function parseWellfoundPage(html: string): WellfoundPage | null {
  const match = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!match) return null;
  let state: WellfoundApolloState | undefined;
  try {
    const data = JSON.parse(match[1]);
    const apollo = data?.props?.pageProps?.apolloState;
    state = (apollo?.data ?? apollo) as WellfoundApolloState | undefined;
  } catch {
    return null;
  }
  if (!state || typeof state !== 'object') return null;

  const jobs: WellfoundPage['jobs'] = [];
  for (const value of Object.values(state)) {
    if (value?.__typename !== 'StartupResult') continue;
    const startup = value as WellfoundStartup;
    for (const ref of startup.highlightedJobListings ?? []) {
      const listing = ref?.__ref ? (state[ref.__ref] as WellfoundListing | undefined) : undefined;
      if (listing?.__typename === 'JobListingSearchResult') jobs.push({ listing, startup });
    }
  }

  const root = state.ROOT_QUERY as Record<string, unknown> | undefined;
  const resultsKey = root ? Object.keys(root).find((k) => k.startsWith('seoLandingPageJobSearchResults')) : undefined;
  const results = (resultsKey ? root![resultsKey] : null) as WellfoundSearchResults | null;
  return {
    jobs,
    pageCount: typeof results?.pageCount === 'number' ? results.pageCount : null,
    totalJobCount: typeof results?.totalJobCount === 'number' ? results.totalJobCount : null,
  };
}

/** One Wellfound listing as a JobPostDto; null for co-founder posts and listings without a title or id. */
export function mapListing(listing: WellfoundListing, startup: WellfoundStartup): JobPostDto | null {
  const title = listing.title?.trim();
  if (!title || listing.id == null) return null;
  if ((listing.jobType ?? '').toLowerCase() === 'cofounder') return null;

  const names = [...new Set((listing.locationNames ?? []).map((n) => n?.trim()).filter(Boolean))] as string[];
  const remoteFor = (listing.acceptedRemoteLocationNames ?? []).filter(Boolean);
  const labels = listing.remote ? [...names, remoteFor.length ? `Remote (${remoteFor.join(', ')})` : 'Remote'] : names;
  const parsed = parseLocationList(labels);

  const description = listing.description?.trim() || null;
  const jobType = listing.jobType ? getJobTypeFromString(listing.jobType) : null;
  const pay = listing.compensation?.split('•')[0]?.trim() || null;
  const posted = typeof listing.liveStartAt === 'number' && listing.liveStartAt > 0
    ? new Date(listing.liveStartAt * 1000).toISOString().split('T')[0]
    : null;
  const id = String(listing.id);

  return new JobPostDto({
    id: `wf-${id}`,
    title,
    companyName: startup.name?.trim() || null,
    companyUrl: startup.slug ? `${WELLFOUND_BASE_URL}/company/${startup.slug}` : null,
    companyLogo: startup.logoUrl ?? null,
    companyDescription: startup.highConcept ?? null,
    jobUrl: `${WELLFOUND_BASE_URL}/jobs/${id}${listing.slug ? `-${listing.slug}` : ''}`,
    location: parsed.location,
    description,
    compensation: resolveCompensation({ text: pay }),
    datePosted: posted,
    jobType: jobType ? [jobType] : null,
    isRemote: !!listing.remote || parsed.remoteMentioned,
    emails: description ? extractEmails(description) : null,
    site: Site.WELLFOUND,
  });
}

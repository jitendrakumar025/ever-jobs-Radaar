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
  Site,
  DescriptionFormat,
  JobType,
} from '@ever-jobs/models';
import {
  StartupJobsException,
  markdownConverter,
  htmlToPlainText,
  extractEmails,
  parseLocationList,
  parseJobPostingLd,
  parseEmploymentTypes,
  randomSleep,
} from '@ever-jobs/common';
import {
  STARTUPJOBS_FEED_URL,
  STARTUPJOBS_HEADERS,
  STARTUPJOBS_DETAIL_CONCURRENCY,
  STARTUPJOBS_DETAIL_ATTEMPTS,
} from './startupjobs.constants';
import { StartupJobsRssItem } from './startupjobs.types';

@SourcePlugin({
  site: Site.STARTUPJOBS,
  name: 'StartupJobs',
  category: 'niche',
})
@Injectable()
export class StartupJobsService implements IScraper {
  private readonly logger = new Logger(StartupJobsService.name);

  // The whole domain sits behind a Cloudflare managed challenge — confirmed
  // live, a plain HTTP client gets "Just a moment..." 403 on every request.
  // TLS/JA3 impersonation (wreq-js), same as source-instahyre, gets a clean
  // 200. There is no JSON API (the previous `/api/jobs` and `/feed.json`
  // guesses both 404 — confirmed live, they never existed); the real,
  // publicly-linked source is the RSS feed at STARTUPJOBS_FEED_URL, a fixed
  // ~50-item "most recent" list with no server-side search/pagination, so
  // filtering by searchTerm happens client-side same as before.
  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const limit = input.resultsWanted ?? 25;

    this.logger.log(`StartupJobs scrape: search="${input.searchTerm ?? ''}" limit=${limit}`);

    let items: StartupJobsRssItem[];
    try {
      const xml = await this.fetchImpersonated(STARTUPJOBS_FEED_URL, input.proxies?.[0]);
      items = this.parseFeed(xml);
    } catch (err: any) {
      this.logger.error(`StartupJobs scrape error: ${err.message}`);
      return new JobResponseDto([]);
    }

    if (items.length === 0) {
      this.logger.warn('StartupJobs feed returned no items');
      return new JobResponseDto([]);
    }

    this.logger.log(`StartupJobs returned ${items.length} raw items`);

    let filtered = items;
    if (input.searchTerm) {
      const term = input.searchTerm.toLowerCase();
      filtered = items.filter((item) => item.title.toLowerCase().includes(term));
    }
    // Spec 5033: the feed has no type filter; an internship request keeps
    // intern-titled items (the JSON-LD employmentType then confirms the type).
    const internship = input.jobType === JobType.INTERNSHIP;
    if (internship) {
      // Item titles are "{role} at {company}"; test the role only.
      const role = (t: string) => (t.lastIndexOf(' at ') > 0 ? t.slice(0, t.lastIndexOf(' at ')) : t);
      filtered = filtered.filter((item) => /\bintern(ship)?s?\b/i.test(role(item.title)));
    }
    filtered = filtered.slice(0, limit);

    const jobs: JobPostDto[] = [];
    for (const item of filtered) {
      try {
        const job = this.mapItem(item, input.descriptionFormat);
        if (job && internship) job.jobType = [JobType.INTERNSHIP];
        if (job) jobs.push(job);
      } catch (err: any) {
        this.logger.warn(`Error mapping StartupJobs item "${item.title}": ${err.message}`);
      }
    }

    await this.enrichFromDetailPages(jobs, input);

    this.logger.log(`StartupJobs mapped ${jobs.length} jobs`);
    return new JobResponseDto(jobs);
  }

  /**
   * Spec 5026: the RSS feed only carries a ~1-sentence snippet (100% of the
   * 8.5k startupjobs rows in the Ritwiz store were under 300 chars). Each
   * detail page embeds a schema.org `JobPosting` with the full description,
   * employment type, structured location and an exact post timestamp
   * (verified live 2026-11-06).
   *
   * Best-effort: the detail pages sit behind an intermittent Cloudflare
   * challenge, so any failure keeps the feed snippet and moves on. Requests
   * are batched with `Promise.allSettled` at low concurrency so one blocked
   * page never fails the scrape.
   */
  private async enrichFromDetailPages(jobs: JobPostDto[], input: ScraperInputDto): Promise<void> {
    let enriched = 0;
    for (let i = 0; i < jobs.length; i += STARTUPJOBS_DETAIL_CONCURRENCY) {
      const batch = jobs.slice(i, i + STARTUPJOBS_DETAIL_CONCURRENCY);
      const outcomes = await Promise.allSettled(
        batch.map(async (job) => {
          const html = await this.fetchImpersonated(job.jobUrl, input.proxies?.[0], STARTUPJOBS_DETAIL_ATTEMPTS);
          return this.applyDetail(job, html, input.descriptionFormat);
        }),
      );
      for (const o of outcomes) {
        if (o.status === 'fulfilled' && o.value) enriched++;
      }
      if (i + STARTUPJOBS_DETAIL_CONCURRENCY < jobs.length) await randomSleep(300, 900);
    }
    this.logger.log(`StartupJobs detail enrichment: ${enriched}/${jobs.length} jobs got full JSON-LD data`);
  }

  /** Merge a detail page's JSON-LD `JobPosting` into the feed-derived job. Returns true when applied. */
  applyDetail(job: JobPostDto, html: string, format?: DescriptionFormat): boolean {
    const posting = parseJobPostingLd(html)[0];
    if (!posting) return false;

    if (posting.description) {
      const raw = posting.description;
      job.description =
        format === DescriptionFormat.PLAIN
          ? htmlToPlainText(raw)
          : format === DescriptionFormat.MARKDOWN
            ? (markdownConverter(raw) ?? raw)
            : raw;
      job.emails = extractEmails(job.description) ?? job.emails;
    }
    if (posting.employmentType) {
      job.employmentType = posting.employmentType;
      const types = parseEmploymentTypes(posting.employmentType);
      if (types.length > 0) job.jobType = types;
    }
    if (posting.datePosted) job.datePosted = posting.datePosted;
    if (posting.validThrough) job.validThrough = posting.validThrough;
    if (posting.hiringOrganizationName && !job.companyName) job.companyName = posting.hiringOrganizationName;
    if (posting.hiringOrganizationUrl) job.companyUrl = posting.hiringOrganizationUrl;
    // The feed's location label also carries the salary
    // ("Mountain View, California, U.S. · $100,000 – $135,000 per year"), so
    // the structured JSON-LD address always wins when present.
    const loc = posting.locations[0];
    if (loc && (loc.city || loc.country)) {
      job.location = new LocationDto({ city: loc.city, state: loc.region, country: loc.country });
    }
    if (posting.remote) job.isRemote = true;
    return true;
  }

  private async fetchImpersonated(url: string, proxy?: string, maxAttempts = 3): Promise<string> {
    let lastStatus = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const res = await impersonateFetch(url, {
        browser: 'chrome_120',
        os: 'windows',
        headers: STARTUPJOBS_HEADERS,
        proxy,
      });
      if (res.status === 200) return res.text();
      lastStatus = res.status;
      if (attempt < maxAttempts) {
        await randomSleep(1000, 3000);
      }
    }
    throw new StartupJobsException(`HTTP ${lastStatus} after ${maxAttempts} attempts`);
  }

  private parseFeed(xml: string): StartupJobsRssItem[] {
    const $ = cheerio.load(xml, { xmlMode: true });
    const items: StartupJobsRssItem[] = [];

    $('item').each((_, el) => {
      const $el = $(el);
      const title = $el.find('title').first().text().trim();
      const link = $el.find('link').first().text().trim();
      const guid = $el.find('guid').first().text().trim() || link;
      const pubDate = $el.find('pubDate').first().text().trim();
      const description = $el.find('description').first().text().trim() || undefined;
      const categories = $el
        .find('category')
        .map((__, cat) => $(cat).text().trim())
        .get()
        .filter(Boolean);

      if (title && guid) {
        items.push({ title, link, guid, pubDate, description, categories });
      }
    });

    return items;
  }

  /**
   * `title` is always "{Job Title} at {Company Name}" — split on the LAST
   * " at " (the company suffix is appended by the site; a job title itself
   * containing " at " is far less likely to be the final occurrence).
   * `description` is a short snippet followed by a blank line and a
   * location string — the feed has no separate location field, confirmed
   * live across every sampled item.
   */
  private mapItem(item: StartupJobsRssItem, format?: DescriptionFormat): JobPostDto | null {
    if (!item.title) return null;

    const splitAt = item.title.lastIndexOf(' at ');
    const title = splitAt > 0 ? item.title.slice(0, splitAt).trim() : item.title;
    const companyName = splitAt > 0 ? item.title.slice(splitAt + 4).trim() : null;

    const idMatch = item.guid.match(/-(\d+)$/);
    const id = idMatch ? idMatch[1] : item.guid;

    const rawDescription = item.description ?? '';
    const lastBreak = rawDescription.lastIndexOf('\n\n');
    const snippet = lastBreak > -1 ? rawDescription.slice(0, lastBreak).trim() : rawDescription;
    const locationLabel = lastBreak > -1 ? rawDescription.slice(lastBreak + 2).trim() : null;

    // The feed snippet is already plain text, not HTML — nothing to convert
    // for PLAIN/HTML formats, only MARKDOWN gets touched (and markdownConverter
    // on plain text is effectively a passthrough with light escaping).
    let description: string | null = snippet || null;
    if (description && format === DescriptionFormat.MARKDOWN) {
      description = markdownConverter(description) ?? description;
    }

    const { location, remoteMentioned } = parseLocationList([locationLabel]);

    const datePosted = item.pubDate ? new Date(item.pubDate).toISOString().split('T')[0] : null;

    return new JobPostDto({
      id: `startupjobs-${id}`,
      title,
      companyName,
      jobUrl: item.guid,
      location,
      description,
      ...(remoteMentioned ? { isRemote: true } : {}),
      datePosted,
      emails: extractEmails(rawDescription),
      site: Site.STARTUPJOBS,
      skills: item.categories.length > 0 ? item.categories : null,
    });
  }
}

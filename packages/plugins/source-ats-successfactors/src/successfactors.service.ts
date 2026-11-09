import { SourcePlugin } from '@ever-jobs/plugin';

// WIP: OData access varies per company config. HTML fallback may need selector updates.
import { Injectable, Logger } from '@nestjs/common';
import * as cheerio from 'cheerio';
import {
  IScraper,
  ScraperInputDto,
  JobResponseDto,
  JobPostDto,
  LocationDto,
  Site,
  DescriptionFormat,
} from '@ever-jobs/models';
import {
  createHttpClient,
  randomSleep,
  htmlToPlainText,
  markdownConverter,
  extractEmails,
  parseLocationList,
} from '@ever-jobs/common';
import {
  CSB_PAGE_SIZE,
  CsbListing,
  buildCsbSearchUrl,
  companyFromHost,
  csbHostFromSlug,
  parseCsbJobPage,
  parseCsbSearchPage,
} from './successfactors-csb';
import {
  SF_HEADERS,
  SF_PAGE_SIZE,
  SF_DELAY_MIN,
  SF_DELAY_MAX,
  parseSfSlug,
  buildSfODataUrl,
  buildSfCareerUrl,
  SF_CSB_DETAIL_CONCURRENCY,
} from './successfactors.constants';
import { SfJobPosting, SfODataResponse } from './successfactors.types';

@SourcePlugin({
  site: Site.SUCCESSFACTORS,
  name: 'SuccessFactors',
  category: 'ats',
  isAts: true,
})
@Injectable()
export class SuccessFactorsService implements IScraper {
  private readonly logger = new Logger(SuccessFactorsService.name);

  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const companySlug = input.companySlug;
    if (!companySlug) {
      this.logger.warn('No companySlug provided for SuccessFactors scraper');
      return new JobResponseDto([]);
    }

    const resultsWanted = input.resultsWanted ?? 100;

    // Spec 5027: real public SuccessFactors job boards are Career Site Builder
    // sites on the customer's own host (e.g. "jobs.cargill.com").
    const csbHost = csbHostFromSlug(companySlug);
    if (csbHost) {
      return new JobResponseDto(await this.scrapeCareerSiteBuilder(input, csbHost, resultsWanted));
    }

    const { instance, companyId } = parseSfSlug(companySlug);

    // Legacy `instance:companyId` path. `{instance}.successfactors.com` is not
    // a real public host and OData needs auth, so this rarely works. It is
    // kept for callers with authenticated/legacy setups.
    // Try OData API first
    const odataJobs = await this.scrapeOData(input, instance, companyId, resultsWanted);
    if (odataJobs.length > 0) {
      this.logger.log(`SuccessFactors OData returned ${odataJobs.length} jobs for ${instance}`);
      return new JobResponseDto(odataJobs);
    }

    // Fallback to HTML scraping if OData returned nothing
    this.logger.log('SuccessFactors: OData returned zero results, falling back to HTML scraping');
    const htmlJobs = await this.scrapeHtml(input, instance, companyId, resultsWanted);
    return new JobResponseDto(htmlJobs);
  }

  /**
   * Career Site Builder: page through `/search/` (25 per page), then fetch
   * each job page for the description in small `Promise.allSettled` batches.
   * A failed detail keeps the listing without a description.
   */
  private async scrapeCareerSiteBuilder(input: ScraperInputDto, host: string, resultsWanted: number): Promise<JobPostDto[]> {
    const client = createHttpClient({ proxies: input.proxies, caCert: input.caCert, timeout: input.requestTimeout });
    client.setHeaders({ ...SF_HEADERS, Accept: 'text/html,application/xhtml+xml' });

    const listings: CsbListing[] = [];
    let startRow = 0;
    try {
      while (listings.length < resultsWanted) {
        const url = buildCsbSearchUrl(host, { keyword: input.searchTerm, location: input.location, startRow });
        const res = await client.get(url);
        const { listings: page, total } = parseCsbSearchPage(String(res.data ?? ''));
        if (page.length === 0) break;
        listings.push(...page.slice(0, resultsWanted - listings.length));
        startRow += CSB_PAGE_SIZE;
        if (page.length < CSB_PAGE_SIZE || (total != null && startRow >= total)) break;
        await randomSleep(SF_DELAY_MIN / 2, SF_DELAY_MAX / 2);
      }
    } catch (err: any) {
      this.logger.warn(`SuccessFactors CSB search failed for ${host}: ${err.message}`);
    }

    const posts: JobPostDto[] = [];
    for (let i = 0; i < listings.length; i += SF_CSB_DETAIL_CONCURRENCY) {
      const batch = listings.slice(i, i + SF_CSB_DETAIL_CONCURRENCY);
      const details = await Promise.allSettled(batch.map(l => client.get(`https://${host}${l.path}`)));
      batch.forEach((l, idx) => {
        const d = details[idx];
        const page = d.status === 'fulfilled' ? parseCsbJobPage(String(d.value.data ?? '')) : null;
        const descriptionHtml = page?.descriptionHtml ?? null;
        const description = descriptionHtml
          ? input.descriptionFormat === DescriptionFormat.HTML
            ? descriptionHtml
            : input.descriptionFormat === DescriptionFormat.MARKDOWN
              ? (markdownConverter(descriptionHtml) ?? htmlToPlainText(descriptionHtml))
              : htmlToPlainText(descriptionHtml)
          : null;
        const locationLabel = page?.location ?? l.location ?? null;
        const { location, remoteMentioned } = parseLocationList([locationLabel]);
        const listDate = l.date ? new Date(l.date) : null;
        const datePosted = page?.datePosted
          ?? (listDate && !isNaN(listDate.getTime()) ? listDate.toISOString().split('T')[0] : null);
        posts.push(new JobPostDto({
          id: `sf-${host}-${l.id}`,
          title: l.title,
          // CSB has no company field in the list. Use the job page's
          // hiringOrganization microdata, else the host's second-level label.
          companyName: page?.companyName ?? companyFromHost(host),
          jobUrl: `https://${host}${l.path}`,
          location,
          description,
          datePosted,
          validThrough: page?.validThrough ?? null,
          ...(remoteMentioned ? { isRemote: true } : {}),
          emails: extractEmails(description),
          site: Site.SUCCESSFACTORS,
          atsId: l.id,
          atsType: 'successfactors',
        }));
      });
    }
    this.logger.log(`SuccessFactors CSB: ${posts.length} jobs (${posts.filter(p => p.description).length} with description) for ${host}`);
    return posts;
  }

  private async scrapeOData(
    input: ScraperInputDto,
    instance: string,
    companyId: string,
    resultsWanted: number,
  ): Promise<JobPostDto[]> {
    const client = createHttpClient({
      proxies: input.proxies,
      caCert: input.caCert,
      timeout: input.requestTimeout,
    });
    client.setHeaders(SF_HEADERS);

    const baseUrl = buildSfODataUrl(instance);
    const jobPosts: JobPostDto[] = [];
    let offset = 0;

    try {
      this.logger.log(`Fetching SuccessFactors OData jobs for ${instance} (company: ${companyId})`);

      while (jobPosts.length < resultsWanted) {
        const params = new URLSearchParams({
          $select:
            'jobReqId,jobTitle,jobDescription,locationObj,department,postingStartDate,jobType,employmentType,companyName,externalJobUrl',
          $top: String(SF_PAGE_SIZE),
          $skip: String(offset),
          $orderby: 'postingStartDate desc',
          $inlinecount: 'allpages',
          $format: 'json',
        });

        const url = `${baseUrl}?${params.toString()}`;
        const response = await client.get<any>(url);
        const data: SfODataResponse = response.data ?? {};
        const listings = data.d?.results ?? [];

        if (listings.length === 0) break;

        const totalCount = data.d?.__count ? parseInt(data.d.__count, 10) : undefined;
        this.logger.log(
          `SuccessFactors: fetched ${listings.length} jobs at offset ${offset} for ${instance}` +
            `${totalCount ? ` (total: ${totalCount})` : ''}`,
        );

        for (const listing of listings) {
          if (jobPosts.length >= resultsWanted) break;

          try {
            const post = this.processODataListing(listing, instance, companyId);
            if (post) {
              jobPosts.push(post);
            }
          } catch (err: any) {
            this.logger.warn(`Error processing SuccessFactors OData listing: ${err.message}`);
          }
        }

        offset += listings.length;

        // If we got less than page size, no more results
        if (listings.length < SF_PAGE_SIZE) break;

        // Respect rate limiting
        await randomSleep(SF_DELAY_MIN, SF_DELAY_MAX);
      }

      this.logger.log(`SuccessFactors OData total: ${jobPosts.length} jobs for ${instance}`);
    } catch (err: any) {
      this.logger.warn(`SuccessFactors OData request failed for ${instance}: ${err.message}`);
    }

    return jobPosts;
  }

  private async scrapeHtml(
    input: ScraperInputDto,
    instance: string,
    companyId: string,
    resultsWanted: number,
  ): Promise<JobPostDto[]> {
    const client = createHttpClient({
      proxies: input.proxies,
      caCert: input.caCert,
      timeout: input.requestTimeout,
    });
    client.setHeaders(SF_HEADERS);

    try {
      const careerUrl = buildSfCareerUrl(
        instance,
        companyId,
        input.searchTerm ?? undefined,
      );

      this.logger.log(`SuccessFactors HTML: fetching ${careerUrl}`);
      const response = await client.get<any>(careerUrl);
      const html = typeof response.data === 'string' ? response.data : '';

      const jobs = this.parseHtml(html, instance, companyId);

      if (jobs.length === 0) {
        this.logger.warn(
          'SuccessFactors HTML: zero jobs extracted -- selectors may need updating',
        );
      }

      this.logger.log(`SuccessFactors HTML: extracted ${jobs.length} jobs for ${instance}`);
      return jobs.slice(0, resultsWanted);
    } catch (err: any) {
      this.logger.error(`SuccessFactors HTML scrape failed for ${instance}: ${err.message}`);
      return [];
    }
  }

  private processODataListing(
    listing: SfJobPosting,
    instance: string,
    companyId: string,
  ): JobPostDto | null {
    const title = listing.jobTitle ?? listing.formattedJobTitle;
    if (!title) return null;

    const jobReqId = listing.jobReqId ?? null;

    // Build job URL
    const jobUrl = listing.externalJobUrl
      ? listing.externalJobUrl
      : `https://${instance}.successfactors.com/career?company=${encodeURIComponent(companyId)}&jobId=${encodeURIComponent(jobReqId ?? '')}`;

    // Build location from locationObj
    const locObj = listing.locationObj;
    const locationParts: string[] = [];
    if (locObj?.city) locationParts.push(locObj.city);
    if (locObj?.state) locationParts.push(locObj.state);
    if (locObj?.country) locationParts.push(locObj.country);
    const locationStr = locationParts.length > 0 ? locationParts.join(', ') : null;

    const location = locationStr
      ? new LocationDto({ city: locObj?.city ?? locationStr, state: locObj?.state, country: locObj?.country })
      : null;

    // Remote detection
    const isRemote = locationStr?.toLowerCase().includes('remote') ?? false;

    // Date from postingStartDate
    const rawDate = listing.postingStartDate ?? null;
    const datePosted = rawDate
      ? (() => {
          try {
            return new Date(rawDate).toISOString().split('T')[0];
          } catch {
            return rawDate;
          }
        })()
      : null;

    return new JobPostDto({
      id: `sf-${instance}-${jobReqId ?? title.replace(/\s+/g, '-').toLowerCase()}`,
      title,
      companyName: listing.companyName ?? companyId,
      jobUrl,
      location,
      datePosted,
      isRemote,
      site: Site.SUCCESSFACTORS,
      // ATS-specific fields
      atsId: jobReqId,
      atsType: 'successfactors',
      department: listing.department ?? null,
      employmentType: listing.employmentType ?? null,
    });
  }

  private parseHtml(
    html: string,
    instance: string,
    companyId: string,
  ): JobPostDto[] {
    const $ = cheerio.load(html);
    const jobs: JobPostDto[] = [];

    // SuccessFactors layouts vary per company; try multiple selectors
    const selectors = [
      '.jobResultItem',
      '.job-result',
      '[data-job-id]',
      'tr.jobRow',
    ];

    let cards: cheerio.Cheerio<any> | null = null;
    for (const sel of selectors) {
      const found = $(sel);
      if (found.length > 0) {
        cards = found;
        break;
      }
    }

    if (!cards || cards.length === 0) {
      return [];
    }

    cards.each((_, el) => {
      try {
        const card = $(el);

        // Extract title from link or heading
        const titleEl = card
          .find('a.jobTitle, h2 a, h3 a, a[href*="jobId"], a[href*="job"]')
          .first();
        const title =
          titleEl.text().trim() || card.find('a').first().text().trim();
        if (!title) return;

        // Extract URL
        let href =
          titleEl.attr('href') ?? card.find('a').first().attr('href') ?? '';
        if (href && !href.startsWith('http')) {
          href = `https://${instance}.successfactors.com${href}`;
        }

        // Extract job ID from URL or data attribute
        const dataJobId = card.attr('data-job-id') ?? null;
        const urlIdMatch = href.match(/jobId=([^&]+)/);
        const jobReqId = dataJobId ?? urlIdMatch?.[1] ?? null;

        const id = jobReqId
          ? `sf-${instance}-${jobReqId}`
          : `sf-${instance}-${Math.abs(this.hashCode(href || title))}`;

        // Extract location
        const locationStr =
          card.find('.jobLocation, .location, [class*="location"]').text().trim() || null;
        const location = locationStr
          ? new LocationDto({ city: locationStr })
          : null;

        const isRemote =
          locationStr?.toLowerCase().includes('remote') ?? false;

        // Extract date
        const dateStr =
          card.find('.jobDate, .date, [class*="date"]').text().trim() || null;
        const datePosted = dateStr
          ? (() => {
              try {
                return new Date(dateStr).toISOString().split('T')[0];
              } catch {
                return dateStr;
              }
            })()
          : null;

        jobs.push(
          new JobPostDto({
            id,
            title,
            companyName: companyId,
            jobUrl: href || '',
            location,
            datePosted,
            isRemote,
            site: Site.SUCCESSFACTORS,
            atsId: jobReqId,
            atsType: 'successfactors',
          }),
        );
      } catch (err: any) {
        // Skip individual card parse errors
      }
    });

    return jobs;
  }

  private hashCode(str: string): number {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash |= 0;
    }
    return hash;
  }
}

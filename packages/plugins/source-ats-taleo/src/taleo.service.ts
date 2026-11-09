import { SourcePlugin } from '@ever-jobs/plugin';

// WIP: Taleo API response format may vary per company deployment.
import { Injectable, Logger } from '@nestjs/common';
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
  extractEmails,
  htmlToPlainText,
  markdownConverter,
} from '@ever-jobs/common';
import {
  TALEO_HEADERS,
  TALEO_DELAY_MIN,
  TALEO_DELAY_MAX,
  TALEO_DETAIL_CONCURRENCY,
  parseTaleoSlug,
} from './taleo.constants';
import { TaleoJobListItem } from './taleo.types';
import {
  TALEO_ENTERPRISE_PAGE_SIZE,
  TaleoMappedRequisition,
  TaleoRequisition,
  buildTaleoDetailUrl,
  buildTaleoRestUrl,
  buildTaleoSearchBody,
  buildTaleoSearchPageUrl,
  cookieHeaderFrom,
  extractTaleoPortalId,
  mapTaleoRequisition,
  parseTaleoDescription,
} from './taleo-enterprise';

@SourcePlugin({
  site: Site.TALEO,
  name: 'Taleo',
  category: 'ats',
  isAts: true,
})
@Injectable()
export class TaleoService implements IScraper {
  private readonly logger = new Logger(TaleoService.name);

  async scrape(input: ScraperInputDto): Promise<JobResponseDto> {
    const companySlug = input.companySlug;
    if (!companySlug) {
      this.logger.warn('No companySlug provided for Taleo scraper');
      return new JobResponseDto([]);
    }

    const { company, careerSection } = parseTaleoSlug(companySlug);

    const client = createHttpClient({
      proxies: input.proxies,
      caCert: input.caCert,
      timeout: input.requestTimeout,
    });
    client.setHeaders(TALEO_HEADERS);

    const resultsWanted = input.resultsWanted ?? 100;
    const companyName = company.charAt(0).toUpperCase() + company.slice(1);
    const mapped: TaleoMappedRequisition[] = [];

    try {
      this.logger.log(`Fetching Taleo jobs for ${company} (careerSection: ${careerSection})`);

      // Step 1: the career-section page gives the portal id and session cookies.
      const searchPage = buildTaleoSearchPageUrl(company, careerSection);
      const pageRes = await client.get<string>(searchPage, { headers: { Accept: 'text/html' }, responseType: 'text' });
      const portal = extractTaleoPortalId(String(pageRes.data ?? ''));
      if (!portal) {
        this.logger.warn(`Taleo: no public career section "${careerSection}" for ${company} (no portal id)`);
        return new JobResponseDto([]);
      }
      const cookie = cookieHeaderFrom(pageRes.headers?.['set-cookie'] as string[] | undefined);

      // Step 2: page through the REST job board.
      let pageNo = 1;
      while (mapped.length < resultsWanted) {
        const res = await client.post<any>(
          buildTaleoRestUrl(company, portal),
          buildTaleoSearchBody(pageNo, input.searchTerm ?? '', input.location ?? ''),
          { headers: { ...(cookie ? { Cookie: cookie } : {}), Referer: searchPage, tz: 'GMT+05:30' } },
        );
        const list: TaleoRequisition[] = res.data?.requisitionList ?? [];
        if (!Array.isArray(list) || list.length === 0) break;
        for (const item of list) {
          const m = mapTaleoRequisition(item);
          if (m && mapped.length < resultsWanted) mapped.push(m);
        }
        const total = res.data?.pagingData?.totalCount;
        if (list.length < TALEO_ENTERPRISE_PAGE_SIZE || (typeof total === 'number' && pageNo * TALEO_ENTERPRISE_PAGE_SIZE >= total)) break;
        pageNo++;
        await randomSleep(TALEO_DELAY_MIN / 2, TALEO_DELAY_MAX / 2);
      }
    } catch (err: any) {
      this.logger.error(`Taleo scrape error for ${company}: ${err.message}`);
      // Fall through with whatever was listed.
    }

    // Step 3: descriptions from each job page, in small allSettled batches.
    const jobPosts: JobPostDto[] = [];
    for (let i = 0; i < mapped.length; i += TALEO_DETAIL_CONCURRENCY) {
      const batch = mapped.slice(i, i + TALEO_DETAIL_CONCURRENCY);
      const details = await Promise.allSettled(batch.map((m) =>
        client.get<string>(buildTaleoDetailUrl(company, careerSection, m.contestNo), { headers: { Accept: 'text/html' }, responseType: 'text' })));
      batch.forEach((m, idx) => {
        const d = details[idx];
        const html = d.status === 'fulfilled' ? parseTaleoDescription(String(d.value.data ?? '')) : null;
        const description = html
          ? input.descriptionFormat === DescriptionFormat.HTML ? html
            : input.descriptionFormat === DescriptionFormat.MARKDOWN ? (markdownConverter(html) ?? htmlToPlainText(html))
              : htmlToPlainText(html)
          : null;
        jobPosts.push(new JobPostDto({
          id: `taleo-${company}-${m.contestNo}`,
          title: m.title,
          companyName,
          jobUrl: buildTaleoDetailUrl(company, careerSection, m.contestNo),
          location: m.location ? new LocationDto({ city: m.location }) : null,
          description,
          datePosted: m.datePosted,
          isRemote: /remote/i.test(m.location ?? '') || /\bremote\b/i.test(m.title),
          emails: extractEmails(description),
          site: Site.TALEO,
          atsId: m.contestNo,
          atsType: 'taleo',
        }));
      });
    }
    this.logger.log(`Taleo total: ${jobPosts.length} jobs (${jobPosts.filter(j => j.description).length} with description) for ${company}`);
    return new JobResponseDto(jobPosts);
  }

  /** @deprecated Spec 5027: legacy flat-response mapper, unused since the REST protocol fix. Removal target: 2027-Q1. */
  private processListing(
    listing: TaleoJobListItem,
    company: string,
    careerSection: string,
  ): JobPostDto | null {
    const title = listing.title;
    if (!title) return null;

    const contestNo = listing.contestNo ?? null;

    // Build job detail URL
    const jobUrl = contestNo
      ? `https://${company}.taleo.net/careersection/${careerSection}/jobdetail.ftl?job=${contestNo}`
      : `https://${company}.taleo.net/careersection/${careerSection}/jobdetail.ftl`;

    // Location
    const locationStr = listing.primaryLocation ?? null;
    const location = locationStr
      ? new LocationDto({ city: locationStr })
      : null;

    // Remote detection
    const isRemote =
      locationStr?.toLowerCase().includes('remote') ?? false;

    // Date: prefer postingDate, fall back to openingDate
    const rawDate = listing.postingDate ?? listing.openingDate ?? null;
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
      id: `taleo-${contestNo ?? title.replace(/\s+/g, '-').toLowerCase()}`,
      title,
      companyName: listing.organization ?? company,
      jobUrl,
      location,
      datePosted,
      isRemote,
      site: Site.TALEO,
      // ATS-specific fields
      atsId: contestNo,
      atsType: 'taleo',
      department: listing.jobField ?? null,
    });
  }
}

import { Body, Controller, HttpCode, Logger, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  DescriptionFormat,
  ScraperInputDto,
  Site,
  SourcesResolveRequestDto,
  type JobPostDto,
  type SourcesResolveResult,
} from '@ever-jobs/models';
import { PluginRegistry } from '@ever-jobs/plugin';
import { resolveAtsFromUrl } from '@ever-jobs/common';

/** Verification scrapes in flight at once. */
export const SOURCES_RESOLVE_CONCURRENCY = 4;
/** Per-URL verification timeout (ms). */
export const SOURCES_RESOLVE_TIMEOUT_MS = 90_000;

const INDIA_RE = /\bindia\b|bengaluru|bangalore|mumbai|pune|hyderabad|new delhi|gurgaon|gurugram|noida|chennai|kolkata|ahmedabad|kochi|cochin/i;

/**
 * Spec 5032: `POST /api/sources/resolve`. Turn pasted job links into
 * `{ site, companySlug }` pairs and, by default, run each plugin once to prove
 * the company really scrapes. The Ritwiz Backend's `scripts/add-company.ts`
 * uses this to append verified seeds to `config/companies.json`.
 */
@ApiTags('Sources')
@Controller('api/sources')
export class SourcesResolveController {
  private readonly logger = new Logger(SourcesResolveController.name);

  constructor(private readonly registry: PluginRegistry) {}

  @Post('resolve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Resolve job/careers URLs to an ATS plugin + companySlug, optionally verifying live' })
  @ApiResponse({ status: 200, description: '{ results: SourcesResolveResult[] } in input order' })
  async resolve(@Body() body: SourcesResolveRequestDto): Promise<{ results: SourcesResolveResult[] }> {
    const verify = body.verify !== false;
    const results: SourcesResolveResult[] = new Array(body.urls.length);
    let next = 0;
    await Promise.allSettled(Array.from({ length: Math.min(SOURCES_RESOLVE_CONCURRENCY, body.urls.length) }, async () => {
      while (next < body.urls.length) {
        const idx = next++;
        results[idx] = await this.resolveOne(body.urls[idx], verify, body.location);
      }
    }));
    body.urls.forEach((url, i) => { if (!results[i]) results[i] = { url, status: 'error', reason: 'internal error' }; });
    this.logger.log(`sources/resolve: ${body.urls.length} urls ${JSON.stringify(results.reduce<Record<string, number>>((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {}))}`);
    return { results };
  }

  private async resolveOne(url: string, verify: boolean, location?: string): Promise<SourcesResolveResult> {
    const r = resolveAtsFromUrl(url);
    if ('unsupported' in r) return { url, status: 'unsupported', reason: r.unsupported };
    const base: SourcesResolveResult = { url, status: 'resolved', site: r.site, companySlug: r.companySlug };
    const scraper = this.registry.getScraper(r.site as Site);
    if (!scraper) return { ...base, status: 'unknown_site', reason: `no plugin registered for "${r.site}"` };
    if (!verify) return base;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const res = await Promise.race([
        scraper.scrape(new ScraperInputDto({ siteType: [r.site as Site], companySlug: r.companySlug, location, resultsWanted: 10, descriptionFormat: DescriptionFormat.PLAIN })),
        new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`timed out after ${SOURCES_RESOLVE_TIMEOUT_MS / 1000}s`)), SOURCES_RESOLVE_TIMEOUT_MS); }),
      ]);
      const jobs: JobPostDto[] = res?.jobs ?? [];
      const indiaJobs = jobs.filter((j) => {
        const loc = j.location;
        const text = [loc?.city, loc?.state, typeof loc?.country === 'string' ? loc.country : ''].filter(Boolean).join(' ');
        return INDIA_RE.test(text) || /^(in|india)$/i.test(String(loc?.country ?? ''));
      }).length;
      return {
        ...base,
        status: jobs.length > 0 ? 'ok' : 'no_jobs',
        jobs: jobs.length,
        indiaJobs,
        companyName: jobs[0]?.companyName ?? null,
        sampleTitle: jobs[0]?.title ?? null,
        ...(jobs.length === 0 ? { reason: 'plugin returned no jobs (empty board, wrong slug, or plugin needs a fix)' } : {}),
      };
    } catch (err: any) {
      return { ...base, status: 'error', reason: String(err?.message ?? err).slice(0, 200) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

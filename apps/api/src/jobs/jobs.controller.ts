import {
  Controller,
  Post,
  Get,
  Param,
  Body,
  Logger,
  Query,
  Res,
  StreamableFile,
  Optional,
  Inject,
  HttpCode,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Headers,
  OnApplicationBootstrap,
} from '@nestjs/common';
import {
  ApiHeader,
  ApiOperation,
  ApiQuery,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import {
  ScraperInputDto,
  type AsyncSearchResult,
  JobPostDto,
  JobAnalysisDto,
  LIVENESS_CHECKER_TOKEN,
  LEGITIMACY_CHECKER_TOKEN,
  type ILivenessChecker,
  type ILegitimacyChecker,
  type LegitimacyInput,
} from '@ever-jobs/models';
import { JobsService } from './jobs.service';
import { JobsAggregator } from './jobs.aggregator';
import { AnalyticsService } from '@ever-jobs/analytics';
import { CacheService } from '../cache/cache.service';
import { JobsAsyncStoreService } from './jobs-async-store.service';

interface SearchResultBody extends AsyncSearchResult {
  count: number;
  jobs: JobPostDto[];
  cached: boolean;
  deduped: boolean;
  raw_count: number;
  dedup_metrics: unknown;
}

/** Spec 5034: the key becomes a Mongo `_id` and a URL path segment, so keep it plain. */
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

@ApiTags('Jobs')
@Controller('api/jobs')
export class JobsController implements OnApplicationBootstrap {
  private readonly logger = new Logger(JobsController.name);

  constructor(
    private readonly jobsService: JobsService,
    private readonly aggregator: JobsAggregator,
    private readonly analyticsService: AnalyticsService,
    private readonly cacheService: CacheService,
    private readonly asyncStore: JobsAsyncStoreService,
    // Spec 740 — opt-in corpus signals. Optional so the controller boots even if a checker
    // module isn't wired; enrichment is simply skipped when the binding is absent.
    @Optional()
    @Inject(LIVENESS_CHECKER_TOKEN)
    private readonly livenessChecker?: ILivenessChecker,
    @Optional()
    @Inject(LEGITIMACY_CHECKER_TOKEN)
    private readonly legitimacyChecker?: ILegitimacyChecker,
  ) {}

  onApplicationBootstrap(): void {
    this.asyncStore.start(request => this.runSearch(
      new ScraperInputDto(request.input), request.dedup, request.liveness, request.legitimacy,
    ));
  }

  /**
   * POST /api/jobs/search
   *
   * Primary job search endpoint. Accepts a JSON body with search criteria
   * and returns results with caching, CSV export, and pagination support.
   *
   * Output format and pagination are controlled via query parameters:
   *   ?format=csv    → returns CSV file download
   *   ?paginate=true&page=1&page_size=10 → paginated JSON
   *   ?dedup=false   → opt out of cross-source deduplication (default true)
   */
  @Post('search')
  @ApiOperation({
    summary: 'Search for jobs across multiple sources',
    description:
      'Searches selected job boards concurrently and returns a merged, sorted list of job postings. ' +
      'Supports caching, CSV export (via ?format=csv), pagination (via ?paginate=true), and ' +
      'cross-source deduplication (default ?dedup=true; pass ?dedup=false to opt out).',
  })
  @ApiQuery({ name: 'format', required: false, description: 'Output format: json (default) or csv', example: 'json' })
  @ApiQuery({ name: 'paginate', required: false, type: Boolean, description: 'Enable pagination' })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Page number (when paginate=true)' })
  @ApiQuery({ name: 'page_size', required: false, type: Number, description: 'Results per page (1-100, default 10)' })
  @ApiQuery({
    name: 'dedup',
    required: false,
    type: Boolean,
    description:
      'Cross-source deduplication. Default true — collapses identical or near-duplicate jobs surfaced by multiple sources into one record. Pass false to keep every observation as a separate result (Spec 003 / FR-1).',
  })
  @ApiResponse({ status: 200, description: 'Job search results' })
  @ApiResponse({ status: 429, description: 'Rate limit exceeded' })
  async searchJobs(
    @Body() input: ScraperInputDto,
    @Query('format') format?: string,
    @Query('paginate') paginateRaw?: string,
    @Query('page') pageRaw?: string,
    @Query('page_size') pageSizeRaw?: string,
    @Query('dedup') dedupRaw?: string,
    @Query('liveness') livenessRaw?: string,
    @Query('legitimacy') legitimacyRaw?: string,
    @Res({ passthrough: true }) res?: Response,
  ) {
    this.logger.log(
      `Search request: sites=${input.siteType?.join(',') ?? 'all'}, term="${input.searchTerm}", location="${input.location}"`,
    );

    const parseBool = (v?: string): boolean =>
      v !== undefined && ['true', '1', 'yes'].includes(v.toLowerCase());
    const parseNum = (v?: string): number | undefined =>
      v === undefined ? undefined : Number(v) || undefined;

    const { jobs, cached, deduped, raw_count, dedup_metrics } = await this.runSearch(
      input,
      dedupRaw,
      livenessRaw,
      legitimacyRaw,
    );

    // ── CSV output ────────────────────────
    if (format?.toLowerCase() === 'csv') {
      const csvLines = this.jobsToCsv(jobs);
      res!.setHeader('Content-Type', 'text/csv');
      res!.setHeader('Content-Disposition', 'attachment; filename=jobs.csv');
      return new StreamableFile(Buffer.from(csvLines, 'utf-8'));
    }

    // ── Pagination ────────────────────────
    const paginate = parseBool(paginateRaw);
    if (paginate) {
      const page = Math.max(1, parseNum(pageRaw) ?? 1);
      const pageSize = Math.min(100, Math.max(1, parseNum(pageSizeRaw) ?? 10));
      const totalPages = Math.ceil(jobs.length / pageSize);
      const start = (page - 1) * pageSize;
      const pageJobs = jobs.slice(start, start + pageSize);

      return {
        count: jobs.length,
        total_pages: totalPages,
        current_page: page,
        page_size: pageSize,
        jobs: pageJobs,
        cached,
        deduped,
        raw_count,
        dedup_metrics,
        next_page: page < totalPages ? page + 1 : null,
        previous_page: page > 1 ? page - 1 : null,
      };
    }

    // ── Standard JSON ─────────────────────
    return { count: jobs.length, jobs, cached, deduped, raw_count, dedup_metrics };
  }

  /**
   * POST /api/jobs/search/submit
   *
   * Async counterpart to `POST /api/jobs/search` — same request body and
   * `dedup`/`liveness`/`legitimacy` query params, but returns a `jobId`
   * immediately instead of blocking on the full scrape. Exists because a
   * synchronous call is bounded below by the slowest of N concurrently-
   * fanned-out sources, and Azure Container Apps' ingress enforces a fixed
   * ~240s timeout on the Consumption plan that isn't configurable — as
   * `resultsWanted` and the site count grow, sync `/search` will eventually
   * exceed that regardless of how well individual scrapers are optimized.
   * Poll `GET /api/jobs/search/submit/:jobId` for the result. No CSV/
   * pagination support here — callers needing those can apply them
   * themselves once they have the full `jobs` array back.
   */
  @Post('search/submit')
  @HttpCode(202)
  @ApiOperation({
    summary: 'Submit an async job search (submit/poll)',
    description:
      'Same search as POST /api/jobs/search, but returns a jobId immediately instead of ' +
      'blocking for the full scrape duration. Poll GET /api/jobs/search/submit/:jobId for the result.',
  })
  @ApiResponse({ status: 202, description: 'Job accepted; poll the returned jobId for the result' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Client-chosen id (8–128 of A–Z a–z 0–9 . _ : -). Becomes the jobId; repeating a key returns the same search instead of starting another (Spec 5034).',
  })
  async submitSearch(
    @Body() input: ScraperInputDto,
    @Query('dedup') dedupRaw?: string,
    @Query('liveness') livenessRaw?: string,
    @Query('legitimacy') legitimacyRaw?: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<{ jobId: string }> {
    const key = idempotencyKey?.trim() || undefined;
    if (key && !IDEMPOTENCY_KEY_RE.test(key)) {
      throw new BadRequestException('Idempotency-Key must be 8–128 characters of A–Z a–z 0–9 . _ : -');
    }
    const jobId = await this.asyncStore.create({ input, dedup: dedupRaw, liveness: livenessRaw, legitimacy: legitimacyRaw }, key);
    this.logger.log('Async search accepted durably [' + jobId + ']');

    return { jobId };
  }

  /**
   * GET /api/jobs/search/submit/:jobId
   *
   * Poll for an async search's status/result. `status` is `pending` while
   * the scrape is still running, `done` with `result` populated on success,
   * or `failed` with `error` set. Unacknowledged results never expire.
   * Unknown IDs return 404; acknowledged IDs return an acknowledged tombstone.
   */
  @Get('search/submit/:jobId')
  @ApiOperation({ summary: 'Poll an async job search for its status/result' })
  @ApiParam({ name: 'jobId', description: 'jobId returned by POST /api/jobs/search/submit' })
  @ApiResponse({ status: 200, description: 'Job status — pending, done (with result), or failed (with error)' })
  @ApiResponse({ status: 404, description: 'Unknown jobId' })
  async getSearchResult(@Param('jobId') jobId: string) {
    const record = await this.asyncStore.get(jobId);
    if (!record) {
      throw new NotFoundException(`No async job found for jobId ${jobId}`);
    }
    return record;
  }

  @Post('search/submit/:jobId/ack')
  @HttpCode(204)
  @ApiOperation({ summary: 'Acknowledge durable consumer ingestion and release the stored result' })
  @ApiResponse({ status: 204, description: 'Acknowledged and cleaned; duplicate acknowledgements are safe' })
  @ApiResponse({ status: 409, description: 'Search has not completed successfully' })
  async acknowledgeSearch(@Param('jobId') jobId: string): Promise<void> {
    const status = await this.asyncStore.acknowledge(jobId);
    if (status === 'missing') throw new NotFoundException('Unknown async search');
    if (status === 'conflict') throw new ConflictException('Only completed searches can be acknowledged');
  }

  /**
   * Shared core of both the sync and async search paths — cache check,
   * scrape fan-out, dedup, and opt-in corpus-signal enrichment. Output-
   * format concerns (CSV, pagination) live only in the sync handler, since
   * they're not meaningful for a stored async result.
   */
  private async runSearch(
    input: ScraperInputDto,
    dedupRaw?: string | null,
    livenessRaw?: string | null,
    legitimacyRaw?: string | null,
  ): Promise<SearchResultBody> {
    // Older Mongo requests stored absent options as BSON null; preserve their defaults.
    const parseBool = (v?: string | null): boolean =>
      v != null && ['true', '1', 'yes'].includes(v.toLowerCase());
    /** Like parseBool but with a configurable default when the param is absent. */
    const parseBoolWithDefault = (v: string | null | undefined, fallback: boolean): boolean => {
      if (v == null) return fallback;
      const s = v.toLowerCase();
      if (['true', '1', 'yes'].includes(s)) return true;
      if (['false', '0', 'no'].includes(s)) return false;
      return fallback;
    };

    // ── Cache check (cache stores RAW fan-out — dedup runs per-request) ──
    const cacheParams = { ...input, endpoint: 'search' };
    const cached = await this.cacheService.get<JobPostDto[]>(cacheParams);
    let rawJobs: JobPostDto[];
    let fromCache = false;

    if (cached) {
      rawJobs = cached;
      fromCache = true;
      this.logger.log(`Cache hit — returning ${rawJobs.length} cached results`);
    } else {
      rawJobs = await this.jobsService.searchJobs(input);
      await this.cacheService.set(cacheParams, rawJobs);
    }

    // ── Dedup (Spec 003 / FR-1) ───────────
    const dedup = parseBoolWithDefault(dedupRaw, true);
    const aggregated = await this.aggregator.aggregateRaw(rawJobs, { dedup });
    const jobs = aggregated.jobs;

    this.logger.log(
      `Returning ${jobs.length} jobs (raw=${aggregated.rawCount}, deduped=${aggregated.deduped}, cached=${fromCache})`,
    );

    // ── Corpus signals (Spec 740) — opt-in; zero work on the default path ──
    if (parseBool(livenessRaw) && this.livenessChecker) {
      await this.enrichLiveness(jobs);
    }
    if (parseBool(legitimacyRaw) && this.legitimacyChecker) {
      this.enrichLegitimacy(jobs);
    }

    return {
      count: jobs.length,
      jobs,
      cached: fromCache,
      deduped: aggregated.deduped,
      raw_count: aggregated.rawCount,
      dedup_metrics: aggregated.dedupMetrics,
    };
  }

  /**
   * POST /api/jobs/analyze
   *
   * Searches jobs then returns summary statistics, company intelligence,
   * and per-site comparison — a different response shape from /search.
   */
  @Post('analyze')
  @ApiOperation({
    summary: 'Search and analyze jobs',
    description:
      'Searches jobs from selected sites, then returns summary statistics, company intelligence, and per-site comparison.',
  })
  @ApiResponse({
    status: 200,
    description: 'Full analysis including summary, company insights, and site comparison.',
  })
  async analyzeJobs(@Body() input: ScraperInputDto): Promise<JobAnalysisDto> {
    this.logger.log(
      `Analyze request: sites=${input.siteType?.join(',') ?? 'all'}, term="${input.searchTerm}", location="${input.location}"`,
    );
    const jobs = await this.jobsService.searchJobs(input);
    const analysis = this.analyticsService.analyze(jobs);
    this.logger.log(`Analysis complete: ${analysis.summary.totalJobs} jobs, ${analysis.companies.length} companies`);
    return analysis;
  }

  // ── Corpus-signal enrichment (Spec 740) ──

  /**
   * Attach per-posting liveness (active/expired/uncertain) by probing each result URL via the
   * `ILivenessChecker` (Spec 721). Best-effort: any failure degrades the whole batch to
   * `uncertain` and never aborts the request.
   */
  private async enrichLiveness(jobs: JobPostDto[]): Promise<void> {
    try {
      const verdicts = await this.livenessChecker!.checkBatch(
        jobs.map((j) => j.jobUrl),
      );
      jobs.forEach((job, i) => {
        const v = verdicts[i];
        job.liveness = v
          ? { state: v.result, checkedAt: v.checkedAt }
          : { state: 'uncertain' };
      });
    } catch (err) {
      this.logger.warn(
        `Liveness enrichment failed; defaulting to uncertain: ${err instanceof Error ? err.message : err}`,
      );
      for (const job of jobs) job.liveness = { state: 'uncertain' };
    }
  }

  /**
   * Attach per-posting legitimacy (verified/likely/uncertain) via the deterministic
   * `ILegitimacyChecker` (Spec 740). Pure + in-memory; derives its input from already-present
   * fields. Folds in the liveness off-platform redirect when liveness ran first.
   */
  private enrichLegitimacy(jobs: JobPostDto[]): void {
    const inputs: LegitimacyInput[] = jobs.map((job) => ({
      hasCompensation: job.compensation != null,
      sourceCount: 1,
      isFromAts: !!job.atsType,
      hasCompanyLogo: !!job.companyLogo,
      descriptionLength: job.description?.length ?? 0,
      redirectsOffPlatform: job.liveness?.state === 'expired' ? true : undefined,
    }));
    const verdicts = this.legitimacyChecker!.assessBatch(inputs);
    jobs.forEach((job, i) => {
      const v = verdicts[i]!;
      job.legitimacy = { state: v.state, reasons: v.reasons };
    });
  }

  // ── CSV helper ──────────────────────────

  /** Convert jobs array to CSV string. */
  private jobsToCsv(jobs: JobPostDto[]): string {
    if (jobs.length === 0) return 'No results\n';

    // Flatten nested objects for CSV
    const flatJobs = jobs.map((job) => {
      const flat: Record<string, string> = {};
      for (const [key, value] of Object.entries(job)) {
        if (value === null || value === undefined) {
          flat[key] = '';
        } else if (typeof value === 'object' && !Array.isArray(value)) {
          for (const [subKey, subVal] of Object.entries(value as Record<string, any>)) {
            flat[`${key}.${subKey}`] = String(subVal ?? '');
          }
        } else if (Array.isArray(value)) {
          flat[key] = value.join('; ');
        } else {
          flat[key] = String(value);
        }
      }
      return flat;
    });

    // Collect all unique headers
    const headers = new Set<string>();
    for (const row of flatJobs) {
      for (const key of Object.keys(row)) {
        headers.add(key);
      }
    }
    const headerArr = [...headers];

    const escape = (v: string) => {
      if (v.includes(',') || v.includes('"') || v.includes('\n')) {
        return `"${v.replace(/"/g, '""')}"`;
      }
      return v;
    };

    const lines = [headerArr.map(escape).join(',')];
    for (const row of flatJobs) {
      lines.push(headerArr.map((h) => escape(row[h] ?? '')).join(','));
    }
    return lines.join('\n') + '\n';
  }
}

import { Body, Controller, HttpCode, Inject, Logger, Optional, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  LIVENESS_CHECKER_TOKEN,
  LivenessCheckRequestDto,
  LivenessJobRefDto,
  Site,
  type ILivenessChecker,
  type LivenessVerdict,
} from '@ever-jobs/models';
import { PluginRegistry } from '@ever-jobs/plugin';

/** How a verdict was obtained. */
export type LivenessMethod = 'source' | 'http' | 'none';
export type LivenessCheckResult = LivenessVerdict & { method: LivenessMethod };

/** Concurrent checks per request; small, because a batch often hits one host. */
export const LIVENESS_CHECK_CONCURRENCY = 8;

/**
 * Spec 5028: `POST /api/liveness/check`. The ingestion pipeline uses it to
 * verify that previously scraped jobs are still open before closing them.
 *
 * For each job:
 *   1. If `site` names a registered plugin implementing `checkLiveness`
 *      (Greenhouse, Lever, Ashby, SmartRecruiters, …), use that
 *      source-specific, usually definitive check.
 *   2. Otherwise, or if (1) returns null or throws, use the generic
 *      `ILivenessChecker` (liveness-http heuristics).
 *
 * Results keep input order. One job never fails the batch (`Promise.allSettled`
 * per worker). `uncertain` never means closed.
 */
@ApiTags('Liveness')
@Controller('api/liveness')
export class LivenessController {
  private readonly logger = new Logger(LivenessController.name);

  constructor(
    private readonly registry: PluginRegistry,
    @Optional()
    @Inject(LIVENESS_CHECKER_TOKEN)
    private readonly checker?: ILivenessChecker,
  ) {}

  @Post('check')
  @HttpCode(200)
  @ApiOperation({ summary: 'Verify whether previously scraped jobs are still open' })
  @ApiResponse({ status: 200, description: '{ results: LivenessCheckResult[] } in input order' })
  async check(@Body() body: LivenessCheckRequestDto): Promise<{ results: LivenessCheckResult[] }> {
    const jobs = body.jobs;
    const results: LivenessCheckResult[] = new Array(jobs.length);
    let next = 0;
    await Promise.allSettled(
      Array.from({ length: Math.min(LIVENESS_CHECK_CONCURRENCY, jobs.length) }, async () => {
        while (next < jobs.length) {
          const idx = next++;
          results[idx] = await this.checkOne(jobs[idx]);
        }
      }),
    );
    // A worker that died mid-item leaves a hole; fill it with a safe verdict.
    for (let i = 0; i < jobs.length; i++) {
      if (!results[i]) results[i] = this.unknown(jobs[i].url, 'none');
    }
    const tally = results.reduce<Record<string, number>>((m, r) => ((m[`${r.method}:${r.result}`] = (m[`${r.method}:${r.result}`] ?? 0) + 1), m), {});
    this.logger.log(`liveness check: ${jobs.length} jobs ${JSON.stringify(tally)}`);
    return { results };
  }

  private async checkOne(ref: LivenessJobRefDto): Promise<LivenessCheckResult> {
    if (ref.site) {
      const scraper = this.registry.getScraper(ref.site as Site);
      if (scraper?.checkLiveness) {
        try {
          const verdict = await scraper.checkLiveness({ url: ref.url, sourceJobId: ref.sourceJobId, companySlug: ref.companySlug });
          if (verdict) return { ...verdict, method: 'source' };
        } catch (err: any) {
          this.logger.warn(`source liveness check failed for ${ref.site}: ${err?.message ?? err}`);
        }
      }
    }
    if (!this.checker) return this.unknown(ref.url, 'none');
    try {
      return { ...(await this.checker.check(ref.url)), method: 'http' };
    } catch {
      return this.unknown(ref.url, 'http');
    }
  }

  private unknown(url: string, method: LivenessMethod): LivenessCheckResult {
    return { url, result: 'uncertain', code: 'fetch_failed', checkedAt: new Date().toISOString(), method };
  }
}

import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';

export type AsyncJobStatus = 'pending' | 'done' | 'failed';

export interface AsyncJobRecord<TResult = unknown> {
  status: AsyncJobStatus;
  result?: TResult;
  error?: string;
  createdAt: number;
}

const JOB_TTL_MS = 60 * 60 * 1000; // 1h — long enough to survive any reasonable poll cadence + retry
const SWEEP_INTERVAL_MS = 10 * 60 * 1000;

/**
 * In-memory submit/poll job store — the async counterpart to the existing
 * synchronous `POST /api/jobs/search`. Exists because that endpoint's
 * response time is bounded below by the slowest of N concurrently-fanned-out
 * sources, and Azure Container Apps' ingress has a fixed ~240s timeout that
 * isn't configurable on the Consumption plan (confirmed against Microsoft's
 * own docs) — as `resultsWanted` and the site count grow, a single
 * synchronous call will eventually exceed that no matter how well each
 * individual scraper is optimized. Submit/poll removes the ceiling: the
 * submit call returns in milliseconds, and the actual scrape runs in the
 * background under this process's own generous internal timeouts.
 *
 * In-memory, not persisted — acceptable today because `aca-ever-jobs` runs
 * as a single always-on replica (`minReplicas: maxReplicas: 1`, confirmed
 * live), so there's no risk of a poll landing on a different instance than
 * the one running the job. A restart mid-job does lose it — the caller
 * (Backend's `EverJobsClient`) treats a missing/never-resolving job as a
 * failure and the caller can resubmit. If this app ever needs >1 replica,
 * this needs to move to Redis (Backend already runs one) or Mongo before
 * that happens, not after.
 */
@Injectable()
export class JobsAsyncStoreService {
  private readonly logger = new Logger(JobsAsyncStoreService.name);
  private readonly jobs = new Map<string, AsyncJobRecord>();

  constructor() {
    setInterval(() => this.sweep(), SWEEP_INTERVAL_MS).unref();
  }

  create(): string {
    const jobId = randomUUID();
    this.jobs.set(jobId, { status: 'pending', createdAt: Date.now() });
    return jobId;
  }

  resolve<TResult>(jobId: string, result: TResult): void {
    const existing = this.jobs.get(jobId);
    this.jobs.set(jobId, { status: 'done', result, createdAt: existing?.createdAt ?? Date.now() });
  }

  reject(jobId: string, error: string): void {
    const existing = this.jobs.get(jobId);
    this.jobs.set(jobId, { status: 'failed', error, createdAt: existing?.createdAt ?? Date.now() });
  }

  get(jobId: string): AsyncJobRecord | undefined {
    return this.jobs.get(jobId);
  }

  private sweep(): void {
    const cutoff = Date.now() - JOB_TTL_MS;
    let swept = 0;
    for (const [jobId, record] of this.jobs) {
      if (record.createdAt < cutoff) {
        this.jobs.delete(jobId);
        swept++;
      }
    }
    if (swept > 0) this.logger.debug(`Swept ${swept} expired async job record(s)`);
  }
}

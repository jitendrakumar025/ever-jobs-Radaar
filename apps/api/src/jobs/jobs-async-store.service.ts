import { Injectable, Inject, Logger, OnModuleDestroy } from '@nestjs/common';
import {
  ASYNC_SEARCH_STORE_TOKEN, type IAsyncSearchStore, type AsyncSearchRequest,
  type AsyncSearchResult, type AsyncSearchRecord, type AsyncSearchClaim,
} from '@ever-jobs/models';

export type AsyncJobStatus = AsyncSearchRecord['status'];
export type AsyncJobRecord = AsyncSearchRecord;

/** Durable queue orchestration. Storage failures never fall back to process memory. */
@Injectable()
export class JobsAsyncStoreService implements OnModuleDestroy {
  private readonly logger = new Logger(JobsAsyncStoreService.name);
  private handler?: (request: AsyncSearchRequest) => Promise<AsyncSearchResult>;
  private timer?: ReturnType<typeof setInterval>;
  private working = false;
  private stopped = false;
  private current?: Promise<void>;

  constructor(@Inject(ASYNC_SEARCH_STORE_TOKEN) private readonly store: IAsyncSearchStore) {}

  start(handler: (request: AsyncSearchRequest) => Promise<AsyncSearchResult>): void {
    this.handler = handler;
    this.timer = setInterval(() => this.kick(), 10_000);
    this.timer.unref();
    this.kick();
  }

  async create(request: AsyncSearchRequest, key?: string): Promise<string> {
    const id = await this.store.create(request, key);
    this.kick();
    return id;
  }

  get(id: string): Promise<AsyncSearchRecord | undefined> { return this.store.get(id); }
  acknowledge(id: string) { return this.store.acknowledge(id); }

  private kick(): void {
    if (this.stopped || this.working || !this.handler) return;
    this.working = true;
    this.current = this.drain().catch(() => {
      this.logger.error('Durable async worker failed; pending searches remain recoverable');
    }).finally(() => { this.working = false; });
  }

  /** One active search per API instance; Mongo leases fence workers across replicas. */
  async drain(): Promise<void> {
    await this.store.cleanupAcknowledged();
    while (!this.stopped && this.handler) {
      const claim = await this.store.claim();
      if (!claim) return;
      await this.execute(claim);
    }
  }

  private async execute(claim: AsyncSearchClaim): Promise<void> {
    let lost = false;
    const heartbeat = setInterval(() => {
      void this.store.renew(claim).then(ok => { if (!ok) lost = true; }).catch(() => { lost = true; });
    }, 30_000);
    const check = () => { if (lost) throw new Error('Async search lease lost'); };
    try {
      if (await this.store.restore(claim)) return;
      let result: AsyncSearchResult;
      try { result = await this.handler!(claim.request); }
      catch (error) {
        check();
        await this.store.fail(claim, error instanceof Error ? error.message : String(error));
        this.logger.warn('Async search failed [' + claim.id + ']');
        return;
      }
      check();
      // Persistence failure is NOT a scrape failure. Leave pending so the next lease can recover the upload.
      await this.store.complete(claim, result);
      this.logger.log('Async search done [' + claim.id + ']: ' + result.count + ' jobs (durable)');
    } finally { clearInterval(heartbeat); }
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    // The container may be killed before this resolves. The next instance reclaims after lease expiry.
    await this.current;
  }
}

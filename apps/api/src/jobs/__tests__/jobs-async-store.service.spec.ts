import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { JobsAsyncStoreService } from '../jobs-async-store.service';
import { AsyncSearchClaim, IAsyncSearchStore, ScraperInputDto } from '@ever-jobs/models';

Logger.overrideLogger(false);
const request = { input: new ScraperInputDto({ siteType: [], searchTerm: 'test' }) };
const claim: AsyncSearchClaim = { id: 'search-1', owner: 'worker-1', request };
function fixture() {
  const store = {
    create: jest.fn().mockResolvedValue('search-1'), get: jest.fn(),
    claim: jest.fn().mockResolvedValueOnce(claim).mockResolvedValue(null),
    renew: jest.fn().mockResolvedValue(true), restore: jest.fn().mockResolvedValue(false),
    complete: jest.fn().mockResolvedValue(undefined), fail: jest.fn().mockResolvedValue(undefined),
    acknowledge: jest.fn().mockResolvedValue('acknowledged'), cleanupAcknowledged: jest.fn(),
  };
  const service = new JobsAsyncStoreService(store as IAsyncSearchStore);
  return { store, service };
}
describe('durable async worker', () => {
  it('executes a persisted request recovered on startup and publishes only after completion', async () => {
    const { store, service } = fixture();
    const handler = jest.fn().mockResolvedValue({ count: 1, jobs: [{ id: 'a' }] });
    service.start(handler);
    await new Promise(resolve => setImmediate(resolve));
    await service.onModuleDestroy();
    expect(handler).toHaveBeenCalledWith(request);
    expect(store.complete).toHaveBeenCalledWith(claim, { count: 1, jobs: [{ id: 'a' }] });
    expect(store.fail).not.toHaveBeenCalled();
  });
  it('restores a completed upload without re-running scraping', async () => {
    const { store, service } = fixture();
    store.restore.mockResolvedValue(true);
    const handler = jest.fn();
    (service as any).handler = handler;
    await service.drain();
    expect(handler).not.toHaveBeenCalled();
    expect(store.complete).not.toHaveBeenCalled();
  });
  it('storage failure leaves the request recoverable instead of marking scrape failed', async () => {
    const { store, service } = fixture();
    store.complete.mockRejectedValue(new Error('DB unavailable'));
    (service as any).handler = jest.fn().mockResolvedValue({ count: 0, jobs: [] });
    await expect(service.drain()).rejects.toThrow('DB unavailable');
    expect(store.fail).not.toHaveBeenCalled();
  });
  it('source failure is persisted explicitly', async () => {
    const { store, service } = fixture();
    (service as any).handler = jest.fn().mockRejectedValue(new Error('source failed'));
    await service.drain();
    expect(store.fail).toHaveBeenCalledWith(claim, 'source failed');
    expect(store.complete).not.toHaveBeenCalled();
  });
  it('does not accept a search when durable creation fails', async () => {
    const { store, service } = fixture();
    store.create.mockRejectedValue(new Error('DB unavailable'));
    await expect(service.create(request)).rejects.toThrow('DB unavailable');
    expect(store.claim).not.toHaveBeenCalled();
  });
  it('serializes local work while new submissions are durably queued', async () => {
    const { store, service } = fixture();
    let release!: (value: { count: number; jobs: never[] }) => void;
    const handler = jest.fn(() => new Promise<{count: number; jobs: never[]}>(resolve => { release = resolve; }));
    service.start(handler);
    await new Promise(resolve => setImmediate(resolve));
    await service.create(request);
    expect(store.claim).toHaveBeenCalledTimes(1);
    release({ count: 0, jobs: [] });
    await new Promise(resolve => setImmediate(resolve));
    await service.onModuleDestroy();
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

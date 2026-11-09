import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { BSON } from 'mongodb';
import { ScraperInputDto, JobPostDto } from '@ever-jobs/models';
import { JobsController } from '../jobs.controller';

Logger.overrideLogger(false);

// Exercise the real BSON conversion locally; no Mongo client or network is used.
function fixture() {
  const job = new JobPostDto({ id: 'test-job', title: 'Engineer', companyName: 'Acme',
    jobUrl: 'https://example.com/job', site: 'linkedin' });
  const jobs = { searchJobs: jest.fn().mockResolvedValue([job]) };
  const aggregator = { aggregateRaw: jest.fn(async (raw: JobPostDto[], options: { dedup: boolean }) => ({
    jobs: raw, rawCount: raw.length, outputCount: raw.length, deduped: options.dedup,
  })) };
  const cache = { get: jest.fn().mockResolvedValue(null), set: jest.fn() };
  const asyncStore = { start: jest.fn() };
  const liveness = { checkBatch: jest.fn().mockResolvedValue([]) };
  const legitimacy = { assessBatch: jest.fn().mockReturnValue([{ state: 'likely', reasons: [] }]) };
  const controller = new JobsController(jobs as any, aggregator as any, {} as any,
    cache as any, asyncStore as any, liveness as any, legitimacy as any);
  controller.onApplicationBootstrap();
  const run = asyncStore.start.mock.calls[0][0];
  return { run, aggregator, liveness, legitimacy };
}

describe('durable async search option BSON regression', () => {
  it.each([
    ['omitted options serialized by the driver', { dedup: undefined, liveness: undefined, legitimacy: undefined }, true, false, false],
    ['all null options already stored', { dedup: null, liveness: null, legitimacy: null }, true, false, false],
    ['null dedup', { dedup: null, liveness: 'false', legitimacy: 'false' }, true, false, false],
    ['null liveness', { dedup: 'false', liveness: null, legitimacy: 'false' }, false, false, false],
    ['null legitimacy', { dedup: 'true', liveness: 'false', legitimacy: null }, true, false, false],
    ['explicit true options', { dedup: 'YES', liveness: 'TRUE', legitimacy: '1' }, true, true, true],
    ['explicit false options', { dedup: '0', liveness: 'false', legitimacy: 'no' }, false, false, false],
    ['unrecognized options preserve defaults', { dedup: 'invalid', liveness: 'invalid', legitimacy: 'invalid' }, true, false, false],
  ])('%s completes with the intended defaults', async (_name, options, dedup, checkLiveness, checkLegitimacy) => {
    const { run, aggregator, liveness, legitimacy } = fixture();
    const request = BSON.deserialize(BSON.serialize({
      input: new ScraperInputDto({ siteType: [], searchTerm: 'engineer' }),
      ...(options as object),
    }, { ignoreUndefined: false }));
    const result = await run(request);
    expect(result.count).toBe(1);
    expect(aggregator.aggregateRaw).toHaveBeenCalledWith(expect.any(Array), { dedup });
    expect(liveness.checkBatch).toHaveBeenCalledTimes(checkLiveness ? 1 : 0);
    expect(legitimacy.assessBatch).toHaveBeenCalledTimes(checkLegitimacy ? 1 : 0);
  });
});

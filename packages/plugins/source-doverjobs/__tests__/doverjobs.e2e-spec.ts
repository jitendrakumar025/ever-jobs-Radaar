/**
 * E2E test for the Dover startup job board (jobs.dover.com).
 *
 * NOTE: hits the live public API. Run sparingly.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { DoverJobsModule, DoverJobsService } from '@ever-jobs/source-doverjobs';
import { ScraperInputDto, Site, DescriptionFormat } from '@ever-jobs/models';

describe('DoverJobsService (E2E)', () => {
  let service: DoverJobsService;

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({ imports: [DoverJobsModule] }).compile();
    service = module.get<DoverJobsService>(DoverJobsService);
  });

  it('returns India-located startup jobs with descriptions', async () => {
    const res = await service.scrape(new ScraperInputDto({
      siteType: [Site.DOVER_JOBS],
      location: 'India',
      resultsWanted: 5,
      descriptionFormat: DescriptionFormat.PLAIN,
    }));
    expect(Array.isArray(res.jobs)).toBe(true);
    if (res.jobs.length > 0) {
      const job = res.jobs[0];
      expect(job.site).toBe(Site.DOVER_JOBS);
      expect(job.jobUrl).toMatch(/^https:\/\/jobs\.dover\.com\/[^/]+\/[0-9a-f-]{36}$/);
      expect(job.companyName).toBeTruthy();
      expect(job.location?.country === 'IN' || job.isRemote).toBe(true);
    }
  }, 120_000);
});

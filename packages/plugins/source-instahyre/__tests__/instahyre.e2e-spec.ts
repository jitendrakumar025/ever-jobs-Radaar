/**
 * E2E test for the Instahyre scraper.
 *
 * NOTE: This test hits the live Instahyre website (via TLS/JA3
 * impersonation past its Cloudflare managed challenge) and may be
 * rate-limited or blocked depending on your network/IP. Run sparingly.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { InstahyreModule, InstahyreService } from '@ever-jobs/source-instahyre';
import { ScraperInputDto, Site, DescriptionFormat } from '@ever-jobs/models';

describe('InstahyreService (E2E)', () => {
  let service: InstahyreService;

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      imports: [InstahyreModule],
    }).compile();

    service = module.get<InstahyreService>(InstahyreService);
  });

  it('should return job results for a basic search', async () => {
    const input = new ScraperInputDto({
      siteType: [Site.INSTAHYRE],
      searchTerm: 'python',
      location: 'Bangalore',
      resultsWanted: 5,
      descriptionFormat: DescriptionFormat.MARKDOWN,
    });

    const response = await service.scrape(input);

    expect(response).toBeDefined();
    expect(response.jobs).toBeDefined();
    expect(Array.isArray(response.jobs)).toBe(true);
    // We may get 0 results if blocked, but should not throw
    if (response.jobs.length > 0) {
      const job = response.jobs[0];
      expect(job.title).toBeDefined();
      expect(typeof job.title).toBe('string');
      expect(job.jobUrl).toContain('instahyre.com');
    }
  });
});
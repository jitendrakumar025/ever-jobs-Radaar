import 'reflect-metadata';
import { JobPostDto, JobResponseDto, LocationDto } from '@ever-jobs/models';
import { SourcesResolveController } from '../sources-resolve.controller';

const job = (title: string, country: string | null, city: string | null = null) =>
  new JobPostDto({ id: title, title, jobUrl: 'u', companyName: 'Acme', location: new LocationDto({ city, country }) });

describe('SourcesResolveController (Spec 5032)', () => {
  const scrapers: Record<string, any> = {
    workable: { scrape: jest.fn().mockResolvedValue(new JobResponseDto([job('SDE', 'India', 'Noida'), job('PM', 'United States', 'NYC')])) },
    keka: { scrape: jest.fn().mockResolvedValue(new JobResponseDto([])) },
    bamboohr: { scrape: jest.fn().mockRejectedValue(new Error('ECONNRESET')) },
  };
  const registry: any = { getScraper: (site: string) => scrapers[site] };

  it('resolves and verifies each URL, preserving order and counting India jobs', async () => {
    const ctrl = new SourcesResolveController(registry);
    const { results } = await ctrl.resolve({ urls: [
      'https://apply.workable.com/innovaccer-analytics/j/D0BC6865F3',
      'https://athenainfonomics.keka.com/careers/applyjob/169211',
      'https://grapecityindia.bamboohr.com/careers/63',
      'https://apply.workable.com/j/D0BC6865F3',
      'https://jobs.lever.co/paytm/abc',
    ] });
    expect(results.map(r => r.status)).toEqual(['ok', 'no_jobs', 'error', 'unsupported', 'unknown_site']);
    expect(results[0]).toMatchObject({ site: 'workable', companySlug: 'innovaccer-analytics', jobs: 2, indiaJobs: 1, companyName: 'Acme', sampleTitle: 'SDE' });
    expect(results[2].reason).toContain('ECONNRESET');
    expect(scrapers.workable.scrape.mock.calls[0][0]).toMatchObject({ companySlug: 'innovaccer-analytics', resultsWanted: 10 });
  });

  it('verify:false only resolves', async () => {
    scrapers.workable.scrape.mockClear();
    const { results } = await new SourcesResolveController(registry).resolve({ urls: ['https://apply.workable.com/innovaccer-analytics/j/X'], verify: false });
    expect(results[0]).toEqual({ url: 'https://apply.workable.com/innovaccer-analytics/j/X', status: 'resolved', site: 'workable', companySlug: 'innovaccer-analytics' });
    expect(scrapers.workable.scrape).not.toHaveBeenCalled();
  });

  it('passes the location through to the verification scrape', async () => {
    scrapers.workable.scrape.mockClear();
    await new SourcesResolveController(registry).resolve({ urls: ['https://apply.workable.com/innovaccer-analytics/j/X'], location: 'India' });
    expect(scrapers.workable.scrape.mock.calls[0][0]).toMatchObject({ location: 'India' });
  });
});

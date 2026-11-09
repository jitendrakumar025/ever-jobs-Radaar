import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { CompensationInterval, DescriptionFormat, JobType, ScraperInputDto, Site } from '@ever-jobs/models';

const mockGet = jest.fn();
const mockAtsCheck = jest.fn();
jest.mock('@ever-jobs/common', () => {
  const actual = jest.requireActual('@ever-jobs/common');
  return {
    ...actual,
    checkAtsJobResource: (...a: unknown[]) => mockAtsCheck(...a),
    randomSleep: jest.fn().mockResolvedValue(undefined),
    createHttpClient: jest.fn(() => ({ get: mockGet, setHeaders: jest.fn() })),
  };
});

import { DoverJobsService } from '../src';

/** Trimmed live responses from jobs.dover.com (2026-11-07). */
const LIST = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/doverjobs-list.json'), 'utf8'));
const DETAIL = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/doverjobs-detail.json'), 'utf8'));
const LIST_URL = 'https://jobs.dover.com/api/v1/job-board/jobs/';
const isIndia = (j: any) => j.locations.some((l: any) => l.location_option?.country === 'IN');

function serve(listPages: any[] = [LIST]) {
  let page = 0;
  mockGet.mockImplementation(async (url: string) => {
    if (url === LIST_URL) return { data: listPages[Math.min(page++, listPages.length - 1)] };
    const id = url.split('/').filter(Boolean).pop();
    const base = LIST.results.find((r: any) => r.id === id) ?? DETAIL;
    return { data: { ...base, user_provided_description: id === DETAIL.id ? DETAIL.user_provided_description : '<p>Role description</p>' } };
  });
}

describe('DoverJobsService (Spec 5030)', () => {
  beforeEach(() => { mockGet.mockReset(); mockAtsCheck.mockReset(); });

  it('keeps only India jobs (on-site city and remote India) for location "India"', async () => {
    serve();
    const res = await new DoverJobsService().scrape(new ScraperInputDto({ location: 'India', resultsWanted: 50, descriptionFormat: DescriptionFormat.PLAIN }));
    const expected = LIST.results.filter(isIndia).length;
    expect(res.jobs).toHaveLength(expected);
    expect(res.jobs.every(j => j.location?.country === 'IN' || j.isRemote)).toBe(true);
    expect(res.jobs.some(j => j.isRemote)).toBe(true);
    expect(res.jobs.some(j => !j.isRemote)).toBe(true);
  });

  it('maps fields: public URL, company, India location, INR compensation, description', async () => {
    serve();
    const res = await new DoverJobsService().scrape(new ScraperInputDto({ location: 'India', resultsWanted: 50, descriptionFormat: DescriptionFormat.PLAIN }));
    const job = res.jobs.find(j => j.id === `doverjobs-${DETAIL.id}`)!;
    expect(job.site).toBe(Site.DOVER_JOBS);
    expect(job.title).toBe(DETAIL.title.trim());
    expect(job.companyName).toBe(DETAIL.client.name);
    expect(job.jobUrl).toBe(`https://jobs.dover.com/${DETAIL.client.slug}/${DETAIL.id}`);
    expect(job.applyUrl).toBe(job.jobUrl);
    expect(job.location).toMatchObject({ country: 'IN' });
    expect(job.compensation).toMatchObject({ currency: DETAIL.compensation.currency_code, interval: CompensationInterval.YEARLY, minAmount: DETAIL.compensation.lower_bound });
    expect((job.description ?? '').length).toBeGreaterThan(300);
    expect(job.description).not.toContain('<p>');
    expect(job.datePosted).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('maps employment types, including internships', async () => {
    serve();
    const res = await new DoverJobsService().scrape(new ScraperInputDto({ resultsWanted: 50 }));
    const intern = LIST.results.find((r: any) => r.employment_type === 'INTERNSHIP');
    expect(res.jobs.find(j => j.id === `doverjobs-${intern.id}`)!.jobType).toEqual([JobType.INTERNSHIP]);
    expect(res.jobs.length).toBe(LIST.results.length);
  });

  it('jobType=internship keeps only Dover INTERNSHIP roles (Spec 5033)', async () => {
    serve();
    const res = await new DoverJobsService().scrape(new ScraperInputDto({ jobType: JobType.INTERNSHIP, resultsWanted: 50 }));
    const expected = LIST.results.filter((r: any) => r.employment_type === 'INTERNSHIP').length;
    expect(expected).toBeGreaterThan(0);
    expect(res.jobs).toHaveLength(expected);
    expect(res.jobs.every(j => j.jobType?.[0] === JobType.INTERNSHIP)).toBe(true);
  });

  it('passes the keyword as q, pages newest-first and stops at the end', async () => {
    serve([{ ...LIST, next: `${LIST_URL}?offset=100` }, { ...LIST, results: [], next: null }]);
    await new DoverJobsService().scrape(new ScraperInputDto({ searchTerm: 'engineer', resultsWanted: 500 }));
    const listCalls = mockGet.mock.calls.filter(([u]) => u === LIST_URL);
    expect(listCalls).toHaveLength(2);
    expect(listCalls[0][1].params).toMatchObject({ q: 'engineer', limit: 100, offset: 0, ordering: 'recent' });
    expect(listCalls[1][1].params).toMatchObject({ offset: 100 });
  });

  it('stops listing once resultsWanted matches are collected', async () => {
    serve([{ ...LIST, next: `${LIST_URL}?offset=100` }]);
    const res = await new DoverJobsService().scrape(new ScraperInputDto({ resultsWanted: 2 }));
    expect(res.jobs).toHaveLength(2);
    expect(mockGet.mock.calls.filter(([u]) => u === LIST_URL)).toHaveLength(1);
  });

  it('isRemote keeps only remote roles; free-text locations match location names', async () => {
    serve();
    const remote = await new DoverJobsService().scrape(new ScraperInputDto({ isRemote: true, resultsWanted: 50 }));
    expect(remote.jobs.every(j => j.isRemote)).toBe(true);
    serve();
    const cochin = await new DoverJobsService().scrape(new ScraperInputDto({ location: 'Cochin', resultsWanted: 50 }));
    expect(cochin.jobs.length).toBeGreaterThan(0);
    expect(cochin.jobs.every(j => /cochin/i.test(j.location?.city ?? ''))).toBe(true);
  });

  it('keeps a job without a description when its detail request fails', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === LIST_URL) return { data: LIST };
      throw new Error('Request failed with status code 502');
    });
    const res = await new DoverJobsService().scrape(new ScraperInputDto({ resultsWanted: 3 }));
    expect(res.jobs).toHaveLength(3);
    expect(res.jobs[0].description).toBeNull();
  });

  it('checkLiveness: uses the detail endpoint from the source id or the public URL', async () => {
    mockAtsCheck.mockResolvedValue({ result: 'expired', code: 'ats_not_found' });
    const svc = new DoverJobsService();
    await svc.checkLiveness({ url: 'x', sourceJobId: `doverjobs-${DETAIL.id}` });
    expect(mockAtsCheck.mock.calls[0][0]).toBe(`https://jobs.dover.com/api/v1/job-board/jobs/${DETAIL.id}/`);
    await svc.checkLiveness({ url: `https://jobs.dover.com/peakflo/${DETAIL.id}` });
    expect(mockAtsCheck.mock.calls[1][0]).toBe(`https://jobs.dover.com/api/v1/job-board/jobs/${DETAIL.id}/`);
    expect(await svc.checkLiveness({ url: 'https://example.com/job/1' })).toBeNull();
  });
});

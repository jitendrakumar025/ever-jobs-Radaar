import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { DescriptionFormat, ScraperInputDto } from '@ever-jobs/models';

const mockGet = jest.fn();
jest.mock('@ever-jobs/common', () => {
  const actual = jest.requireActual('@ever-jobs/common');
  return {
    ...actual,
    randomSleep: jest.fn().mockResolvedValue(undefined),
    createHttpClient: jest.fn(() => ({ get: mockGet, setHeaders: jest.fn() })),
  };
});

import { SuccessFactorsService } from '../src';
import { csbHostFromSlug, parseCsbJobPage, parseCsbSearchPage, buildCsbSearchUrl, companyFromHost } from '../src/successfactors-csb';

/** Trimmed real pages from jobs.cargill.com, captured 2026-11-06. */
const SEARCH = fs.readFileSync(path.join(__dirname, 'fixtures/csb-search-cargill.html'), 'utf8');
const JOB = fs.readFileSync(path.join(__dirname, 'fixtures/csb-job-cargill.html'), 'utf8');

describe('SuccessFactors Career Site Builder (Spec 5027)', () => {
  beforeEach(() => mockGet.mockReset());

  it('recognises host/URL slugs and leaves legacy instance:company slugs alone', () => {
    expect(csbHostFromSlug('jobs.cargill.com')).toBe('jobs.cargill.com');
    expect(csbHostFromSlug('https://jobs.cargill.com/search/')).toBe('jobs.cargill.com');
    expect(csbHostFromSlug('sap:SAP')).toBeNull();
    expect(csbHostFromSlug('cargill')).toBeNull();
  });

  it('builds the search URL with keyword, location and paging', () => {
    expect(buildCsbSearchUrl('jobs.cargill.com', { location: 'India', startRow: 25 }))
      .toBe('https://jobs.cargill.com/search/?q=&locationsearch=India&startrow=25');
  });

  it('parses the tile search page: ids, titles, paths, locations and the total', () => {
    const { listings, total } = parseCsbSearchPage(SEARCH);
    expect(total).toBe(83);
    expect(listings).toHaveLength(3);
    expect(listings[0]).toMatchObject({
      id: '1375926857',
      title: 'Dairy Feed Sales Officer',
      path: '/job/Ahmedabad-Dairy-Feed-Sales-Officer-Guja-382330/1375926857/',
    });
    expect(listings[0].location).toContain('Ahmedabad');
  });

  it('parses the job page: description, microdata company, date and address', () => {
    const page = parseCsbJobPage(JOB);
    expect(page.descriptionHtml).toContain('Job Purpose and Impact');
    expect(page.companyName).toBe('Cargill');
    expect(page.datePosted).toBe('2026-10-27');
    expect(page.location).toBe('Ahmedabad, Guja, IN');
    // Spec 5028: "Fri Nov 27 18:30:00 UTC 2026"
    expect(page.validThrough).toBe('2026-11-27T18:30:00.000Z');
  });

  it('companyFromHost is a sane last resort', () => {
    expect(companyFromHost('jobs.cargill.com')).toBe('Cargill');
    expect(companyFromHost('careers.aktglobal.com')).toBe('Aktglobal');
  });

  it('scrape(): host slug → search + detail hydration → complete jobs', async () => {
    mockGet.mockImplementation(async (url: string) => ({ data: url.includes('/search/') ? SEARCH : JOB }));
    const res = await new SuccessFactorsService().scrape(new ScraperInputDto({
      companySlug: 'jobs.cargill.com', location: 'India', resultsWanted: 10, descriptionFormat: DescriptionFormat.PLAIN,
    }));
    expect(mockGet.mock.calls[0][0]).toBe('https://jobs.cargill.com/search/?q=&locationsearch=India&startrow=0');
    expect(res.jobs).toHaveLength(3);
    const job = res.jobs[0];
    expect(job.companyName).toBe('Cargill');
    expect(job.jobUrl).toBe('https://jobs.cargill.com/job/Ahmedabad-Dairy-Feed-Sales-Officer-Guja-382330/1375926857/');
    expect(job.description).toContain('Job Purpose and Impact');
    expect(job.description).not.toContain('<div');
    expect(job.datePosted).toBe('2026-10-27');
  });

  it('scrape(): a failed job page keeps the listing without a description', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.includes('/search/')) return { data: SEARCH };
      throw new Error('Request failed with status code 503');
    });
    const res = await new SuccessFactorsService().scrape(new ScraperInputDto({ companySlug: 'jobs.cargill.com', resultsWanted: 10 }));
    expect(res.jobs).toHaveLength(3);
    expect(res.jobs[0].description).toBeNull();
    expect(res.jobs[0].companyName).toBe('Cargill');
  });
});

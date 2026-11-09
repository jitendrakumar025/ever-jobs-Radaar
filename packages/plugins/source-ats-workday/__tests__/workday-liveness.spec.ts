import 'reflect-metadata';
import { ScraperInputDto } from '@ever-jobs/models';

const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('@ever-jobs/common', () => {
  const actual = jest.requireActual('@ever-jobs/common');
  return {
    ...actual,
    randomSleep: jest.fn().mockResolvedValue(undefined),
    createHttpClient: jest.fn(() => ({ get: mockGet, post: mockPost, setHeaders: jest.fn() })),
  };
});

import { WorkdayService } from '../src';
import { cleanWorkdayOrgName, isWorkdayUnavailablePage, workdayDetailApiFromJobUrl } from '../src/workday.constants';

/** Text of the real page served by wd1/wd5 CXS endpoints on 2026-11-07. */
const MAINTENANCE = '<!DOCTYPE html><html lang="en"><head><title>Workday is currently unavailable.</title></head><body>Workday is currently unavailable. We are experiencing a service interruption. Your service will be restored as quickly as possible.</body></html>';
const JOB_URL = 'https://salesforce.wd12.myworkdayjobs.com/External_Career_Site/job/Virginia---Mclean/Senior-Manager--Competitive-Intelligence-PACE---Agentforce_JR365379';

describe('Workday helpers (Spec 5028)', () => {
  it('derives the CXS detail API from the public job URL (with or without locale)', () => {
    expect(workdayDetailApiFromJobUrl(JOB_URL)).toBe(
      'https://salesforce.wd12.myworkdayjobs.com/wday/cxs/salesforce/External_Career_Site/job/Virginia---Mclean/Senior-Manager--Competitive-Intelligence-PACE---Agentforce_JR365379');
    expect(workdayDetailApiFromJobUrl('https://intel.wd1.myworkdayjobs.com/en-US/External/job/India-Bangalore/Engineer_JR0001?source=x'))
      .toBe('https://intel.wd1.myworkdayjobs.com/wday/cxs/intel/External/job/India-Bangalore/Engineer_JR0001');
    expect(workdayDetailApiFromJobUrl('https://boards.greenhouse.io/x/jobs/1')).toBeNull();
    expect(workdayDetailApiFromJobUrl(null)).toBeNull();
  });

  it('strips the Workday entity-code prefix from company names', () => {
    expect(cleanWorkdayOrgName('100 Salesforce, Inc.')).toBe('Salesforce, Inc.');
    expect(cleanWorkdayOrgName('3M Company')).toBe('3M Company');
    expect(cleanWorkdayOrgName('Intel Corporation')).toBe('Intel Corporation');
  });

  it('recognises the maintenance page and not JSON payloads', () => {
    expect(isWorkdayUnavailablePage(MAINTENANCE)).toBe(true);
    expect(isWorkdayUnavailablePage({ jobPostings: [] })).toBe(false);
  });
});

describe('WorkdayService during maintenance and checkLiveness (Spec 5028)', () => {
  beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); });

  it('scrape(): a maintenance page yields no jobs and a warning, without throwing', async () => {
    mockPost.mockResolvedValue({ data: MAINTENANCE });
    const svc: any = new WorkdayService();
    const warns: string[] = [];
    svc.logger.warn = (m: string) => warns.push(m);
    const res = await svc.scrape(new ScraperInputDto({ companySlug: 'crowdstrike:5:crowdstrikecareers' }));
    expect(res.jobs).toEqual([]);
    expect(warns.join(' ')).toContain('unavailable (maintenance page)');
  });

  it.each<[string, any, string, string]>([
    ['open job', { status: 200, data: { jobPostingInfo: { canApply: true, title: 'x' } } }, 'active', 'ats_listed'],
    ['removed job', { status: 404, data: { errorCode: 'NOT_FOUND' } }, 'expired', 'ats_not_found'],
    ['maintenance window', { status: 200, data: MAINTENANCE }, 'uncertain', 'service_unavailable'],
    ['visible but closed to applications', { status: 200, data: { jobPostingInfo: { canApply: false } } }, 'uncertain', 'no_apply_control'],
    ['rate limited', { status: 429, data: '' }, 'uncertain', 'access_blocked'],
  ])('checkLiveness: %s', async (_name, response, result, code) => {
    mockGet.mockResolvedValue(response);
    const v = await new WorkdayService().checkLiveness({ url: JOB_URL, sourceJobId: 'wd-salesforce-JR365379' });
    expect(mockGet.mock.calls[0][0]).toContain('/wday/cxs/salesforce/External_Career_Site/job/');
    expect(v).toMatchObject({ result, code });
  });

  it('checkLiveness: a non-Workday URL returns null so the caller falls back', async () => {
    expect(await new WorkdayService().checkLiveness({ url: 'https://example.com/job/1' })).toBeNull();
    expect(mockGet).not.toHaveBeenCalled();
  });
});

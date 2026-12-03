import 'reflect-metadata';
import { DescriptionFormat, JobType, ScraperInputDto } from '@ever-jobs/models';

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
import { allocateWorkdayQuotas, findCountryFacet, findInternFacet, planWorkdaySweep, workdayCountryName, WORKDAY_MAX_LIST_OFFSET, WORKDAY_SWEEP_CYCLE_MS } from '../src/workday.constants';
import { WORKDAY_TENANTS } from '../src/workday-tenants';

const INDIA = 'c4f78be1a8f14da0ab49ce1162348a5e';

/** List positions a CXS page answers with, honouring offset and limit (at most 20), for a list of `total` jobs. */
const page = (total: number, body: { offset: number; limit: number }) =>
  Array.from({ length: Math.max(0, Math.min(body.limit, 20, total - body.offset)) }, (_, i) => body.offset + i);

/** Facet shape seen on salesforce/wd12 (custom country facet + nested locations), 2026-11-07. */
const SALESFORCE_FACETS = [
  { facetParameter: 'CF_-_REC_-_LRV_-_Job_Posting_Anchor_-_Country_from_Job_Posting_Location_Extended', values: [
    { descriptor: 'United States of America', id: 'bc33aa3152ec42d4995f4791a106ed09', count: 900 },
    { descriptor: 'India', id: INDIA, count: 88 },
  ] },
  { facetParameter: 'locationMainGroup', values: [
    { facetParameter: 'locations', values: [
      { descriptor: 'India - Bangalore', id: 'blr', count: 66 },
      { descriptor: 'India - Hyderabad', id: 'hyd', count: 60 },
    ] },
  ] },
];
/** A tenant that only exposes city-level locations. */
const CITY_ONLY_FACETS = [{ facetParameter: 'locations', values: [
  { descriptor: 'Bengaluru, India', id: 'b1', count: 7 },
  { descriptor: 'IND.Pune', id: 'p1', count: 3 },
  { descriptor: 'Indianapolis, IN, United States', id: 'x', count: 50 },
  { descriptor: 'London, United Kingdom', id: 'l', count: 9 },
] }];

describe('Workday country helpers (Spec 5029)', () => {
  it('uses the country-level facet, whatever the tenant calls it', () => {
    expect(findCountryFacet(SALESFORCE_FACETS, 'India')).toEqual({
      appliedFacets: { 'CF_-_REC_-_LRV_-_Job_Posting_Anchor_-_Country_from_Job_Posting_Location_Extended': [INDIA] },
      count: 88,
    });
  });

  it('falls back to India city values, and does not match Indianapolis', () => {
    expect(findCountryFacet(CITY_ONLY_FACETS, 'India')).toEqual({ appliedFacets: { locations: ['b1', 'p1'] }, count: 10 });
  });

  it('returns null when the tenant has no openings in the country', () => {
    expect(findCountryFacet([{ facetParameter: 'locationCountry', values: [{ descriptor: 'Germany', id: 'de', count: 4 }] }], 'India')).toBeNull();
    expect(findCountryFacet(undefined, 'India')).toBeNull();
  });

  it('workdayCountryName accepts country names only', () => {
    expect(workdayCountryName('India')).toBe('India');
    expect(workdayCountryName('Bengaluru')).toBeNull();
    expect(workdayCountryName(undefined)).toBeNull();
  });

  it('allocateWorkdayQuotas: small tenants get all their jobs, big ones share the rest', () => {
    const q = allocateWorkdayQuotas([
      { slug: 'accenture', count: 33622 }, { slug: 'salesforce', count: 88 }, { slug: 'tiny', count: 3 }, { slug: 'none', count: 0 },
    ], 100);
    expect(q.get('tiny')).toBe(3);
    expect(q.get('salesforce')).toBe(49);
    expect(q.get('accenture')).toBe(48);
    expect(q.has('none')).toBe(false);
    expect([...q.values()].reduce((a, b) => a + b, 0)).toBe(100);
  });
});

describe('WorkdayService no-company India sweep (Spec 5029)', () => {
  const MAINTENANCE = '<!DOCTYPE html><html><head><title>Workday is currently unavailable.</title></head><body>Workday is currently unavailable.</body></html>';
  const posting = (company: string, n: number) => ({ title: `Role ${n}`, externalPath: `/job/India-Bangalore/Role-${n}_JR${n}`, locationsText: 'India - Bangalore', postedOn: 'Posted Today' });

  beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); });

  it('probes every registry tenant, skips down/missing/no-India ones, filters by the India facet, shares the budget', async () => {
    mockPost.mockImplementation(async (url: string, body: any) => {
      const company = url.split('/wday/cxs/')[1].split('/')[0];
      if (company === 'accenture') {
        if (body.limit === 1) return { status: 200, data: { total: 2000, facets: [{ facetParameter: 'locationCountry', values: [{ descriptor: 'India', id: INDIA, count: 33622 }] }] } };
        return { status: 200, data: { total: 33622, jobPostings: page(33622, body).map((i) => posting(company, i)) } };
      }
      if (company === 'salesforce') {
        if (body.limit === 1) return { status: 200, data: { total: 1559, facets: SALESFORCE_FACETS } };
        return { status: 200, data: { total: 88, jobPostings: page(88, body).map((i) => posting(company, 100 + i)) } };
      }
      if (company === 'intel') return { status: 404, data: { errorCode: 'S21' } };
      if (company === 'crowdstrike') return { status: 200, data: { total: 10, facets: [{ facetParameter: 'locationCountry', values: [{ descriptor: 'Germany', id: 'de', count: 10 }] }] } };
      return { status: 200, data: MAINTENANCE };
    });
    mockGet.mockResolvedValue({ data: { jobPostingInfo: { jobDescription: '<p>' + 'x'.repeat(400) + '</p>', location: 'India - Bangalore', canApply: true }, hiringOrganization: { name: '100 Accenture' } } });

    const svc: any = new WorkdayService();
    const logs: string[] = [];
    svc.logger.log = (m: string) => logs.push(m);
    svc.logger.warn = (m: string) => logs.push(m);
    const res = await svc.scrape(new ScraperInputDto({ location: 'India', resultsWanted: 10, descriptionFormat: DescriptionFormat.PLAIN }));

    // One probe per registry tenant.
    const probes = mockPost.mock.calls.filter(([, b]) => b.limit === 1);
    expect(probes).toHaveLength(WORKDAY_TENANTS.length);
    // List calls carry the India facet.
    const lists = mockPost.mock.calls.filter(([, b]) => b.limit !== 1);
    const sfList = lists.find(([u]) => u.includes('/salesforce/'))!;
    expect(Object.values(sfList[1].appliedFacets)).toEqual([[INDIA]]);
    // Budget of 10 shared between the two India tenants.
    expect(res.jobs).toHaveLength(10);
    expect(res.jobs.filter((j: any) => j.id.startsWith('wd-salesforce-'))).toHaveLength(5);
    expect(res.jobs.filter((j: any) => j.id.startsWith('wd-accenture-'))).toHaveLength(5);
    expect(logs.join(' ')).toMatch(/tenants in maintenance, skipped this run/);
  });

  it('refuses a worldwide sweep without a country', async () => {
    const res = await new WorkdayService().scrape(new ScraperInputDto({ resultsWanted: 10 }));
    expect(res.jobs).toEqual([]);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('companySlug + India location filters that one tenant', async () => {
    mockPost.mockImplementation(async (_u: string, body: any) => body.limit === 1
      ? { status: 200, data: { facets: SALESFORCE_FACETS } }
      : { status: 200, data: { jobPostings: [posting('salesforce', 1)] } });
    mockGet.mockResolvedValue({ data: { jobPostingInfo: { jobDescription: '<p>d</p>' } } });
    const res = await new WorkdayService().scrape(new ScraperInputDto({ companySlug: 'salesforce:12:External_Career_Site', location: 'India' }));
    expect(res.jobs).toHaveLength(1);
    expect(Object.values(mockPost.mock.calls[1][1].appliedFacets)).toEqual([[INDIA]]);
  });
});

/** Intel/wd1 facet shape (2026-11-07): interns tagged in two facets. */
const INTEL_FACETS = [
  { facetParameter: 'jobFamilyGroup', values: [
    { descriptor: 'Engineering', id: 'eng', count: 500 },
    { descriptor: 'Intern', id: 'jfg-intern', count: 93 },
  ] },
  { facetParameter: 'workerSubType', values: [
    { descriptor: 'Regular', id: 'reg', count: 700 },
    { descriptor: 'Student / Intern (Fixed Term)', id: 'wst-intern', count: 93 },
  ] },
  { facetParameter: 'timeType', values: [{ descriptor: 'Full time', id: 'ft', count: 860 }] },
  { facetParameter: 'locationMainGroup', values: [{ facetParameter: 'locations', values: [{ descriptor: 'Internet City, Dubai', id: 'dxb', count: 5 }] }] },
];

describe('Workday internship mode (Spec 5033)', () => {
  beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); });

  it('findInternFacet picks an intern facet, skips location facets and "Internal"/"Graduate" values', () => {
    const r = findInternFacet(INTEL_FACETS)!;
    expect(r.count).toBe(93);
    expect(['jobFamilyGroup', 'workerSubType']).toContain(Object.keys(r.appliedFacets)[0]);
    expect(findInternFacet([{ facetParameter: 'jobFamily', values: [
      { descriptor: 'Internal Audit', id: 'ia', count: 4 }, { descriptor: 'Graduate Programme', id: 'g', count: 9 },
    ] }])).toBeNull();
    expect(findInternFacet([{ facetParameter: 'workerSubType', values: [{ descriptor: 'Intern', id: 'i', count: 0 }] }])).toBeNull();
    expect(findInternFacet(undefined)).toBeNull();
  });

  it('sweep: intern facet looked up under the India filter; tenants without one skipped; jobs tagged INTERNSHIP', async () => {
    const countryFacets = (count: number) => [{ facetParameter: 'locationCountry', values: [{ descriptor: 'India', id: INDIA, count }] }];
    mockPost.mockImplementation(async (url: string, body: any) => {
      const company = url.split('/wday/cxs/')[1].split('/')[0];
      const filtered = Object.keys(body.appliedFacets ?? {}).length > 0;
      if (company === 'intel') {
        if (body.limit === 1 && !filtered) return { status: 200, data: { total: 865, facets: countryFacets(120) } };
        if (body.limit === 1) return { status: 200, data: { total: 120, facets: INTEL_FACETS.map((f) => f.facetParameter === 'locationMainGroup' ? f : { ...f, values: f.values.map((v: any) => ({ ...v, count: Math.min(v.count, 12) })) }) } };
        return { status: 200, data: { total: 12, jobPostings: page(12, body).map((i) => posting(i)) } };
      }
      if (company === 'salesforce') {
        if (body.limit === 1 && !filtered) return { status: 200, data: { total: 1550, facets: SALESFORCE_FACETS } };
        if (body.limit === 1) return { status: 200, data: { total: 88, facets: [{ facetParameter: 'workerSubType', values: [{ descriptor: 'Regular', id: 'reg', count: 88 }] }] } };
      }
      return { status: 404, data: {} };
    });
    mockGet.mockResolvedValue({ data: { jobPostingInfo: { jobDescription: '<p>d</p>', location: 'India - Bangalore' } } });

    const res = await new WorkdayService().scrape(new ScraperInputDto({ location: 'India', jobType: JobType.INTERNSHIP, resultsWanted: 50 }));

    const intelList = mockPost.mock.calls.find(([u, b]) => u.includes('/intel/') && b.limit !== 1)!;
    expect(intelList[1].appliedFacets.locationCountry).toEqual([INDIA]);
    expect(Object.keys(intelList[1].appliedFacets)).toHaveLength(2);
    expect(mockPost.mock.calls.some(([u, b]) => u.includes('/salesforce/') && b.limit !== 1)).toBe(false);
    expect(res.jobs).toHaveLength(12);
    expect(res.jobs.every((j) => j.jobType?.[0] === JobType.INTERNSHIP)).toBe(true);
  });

  it('companySlug + internship without a country uses the intern facet alone', async () => {
    mockPost.mockImplementation(async (_u: string, body: any) => body.limit === 1
      ? { status: 200, data: { total: 865, facets: INTEL_FACETS } }
      : { status: 200, data: { jobPostings: [posting(1)] } });
    mockGet.mockResolvedValue({ data: { jobPostingInfo: { jobDescription: '<p>d</p>' } } });
    const res = await new WorkdayService().scrape(new ScraperInputDto({ companySlug: 'intel:1:External', jobType: JobType.INTERNSHIP }));
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(Object.values(mockPost.mock.calls[1][1].appliedFacets)[0]).toHaveLength(1);
    expect(res.jobs[0].jobType).toEqual([JobType.INTERNSHIP]);
  });
});

function posting(n: number) {
  return { title: `Intern ${n}`, externalPath: `/job/India-Bangalore/Intern-${n}_JR${n}`, locationsText: 'India - Bangalore', postedOn: 'Posted Today' };
}

describe('Workday sweep rotation (Spec 5037)', () => {
  const total = (plans: Map<string, { fresh: number; size: number }>) => [...plans.values()].reduce((a, p) => a + p.fresh + p.size, 0);

  it('gives every tenant its newest jobs, then windows sized for a pass every 12 cycles, within the budget', () => {
    const plans = planWorkdaySweep([
      { slug: 'big', count: 1203 }, { slug: 'mid', count: 123 }, { slug: 'tiny', count: 2 }, { slug: 'none', count: 0 },
    ], 200, 0);
    expect(plans.has('none')).toBe(false);
    expect(plans.get('tiny')).toEqual({ fresh: 2, start: 2, size: 0, end: 2 });
    expect(plans.get('mid')!.fresh).toBe(3);
    expect(plans.get('big')!.fresh).toBe(3);
    // Wanted per cycle: mid ceil(120/12) = 10, big ceil(1200/12) = 100; the leftover goes to the rest of their older jobs.
    expect(plans.get('mid')!.size).toBeGreaterThanOrEqual(10);
    expect(plans.get('big')!.size).toBeGreaterThanOrEqual(100);
    expect(total(plans)).toBe(200);
  });

  it('moves each window on every cycle, so successive sweeps read every older job', () => {
    const read = new Set<number>();
    for (let cycle = 500; cycle < 520; cycle++) {
      const p = planWorkdaySweep([{ slug: 'acme', count: 103 }], 13, cycle).get('acme')!;
      expect(p.fresh).toBe(3);
      expect(p.size).toBe(10);
      for (let i = 0; i < p.size; i++) read.add(p.fresh + ((p.start - p.fresh + i) % (p.end - p.fresh)));
    }
    // 100 older jobs, 10 per cycle: 10 cycles read them all (20 cycles here).
    expect(read.size).toBe(100);
    expect(Math.min(...read)).toBe(3);
    expect(Math.max(...read)).toBe(102);
  });

  it('a budget below the tenant count falls back to sharing the newest jobs fairly', () => {
    const plans = planWorkdaySweep([{ slug: 'a', count: 50 }, { slug: 'b', count: 50 }, { slug: 'c', count: 50 }], 4, 7);
    expect(total(plans)).toBe(4);
    expect([...plans.values()].every((p) => p.size === 0)).toBe(true);
  });

  it('never reads past the deepest list position CXS is relied on for', () => {
    const p = planWorkdaySweep([{ slug: 'accenture', count: 33622 }], 600, 123456).get('accenture')!;
    expect(p.end).toBe(WORKDAY_MAX_LIST_OFFSET);
    expect(p.start).toBeLessThan(WORKDAY_MAX_LIST_OFFSET);
  });

  it('two sweeps a cycle apart list different parts of a big tenant, plus its newest jobs each time', async () => {
    const posting = (n: number) => ({ title: `Role ${n}`, externalPath: `/job/India-Pune/Role-${n}_JR${n}`, locationsText: 'India - Pune', postedOn: 'Posted Today' });
    mockPost.mockImplementation(async (url: string, body: any) => {
      const company = url.split('/wday/cxs/')[1].split('/')[0];
      if (company !== 'genpact') return { status: 404, data: {} };
      if (body.limit === 1) return { status: 200, data: { total: 900, facets: [{ facetParameter: 'locationCountry', values: [{ descriptor: 'India', id: INDIA, count: 900 }] }] } };
      return { status: 200, data: { total: 900, jobPostings: page(900, body).map(posting) } };
    });
    mockGet.mockResolvedValue({ data: { jobPostingInfo: { jobDescription: '<p>d</p>', location: 'India - Pune' } } });
    const now = jest.spyOn(Date, 'now');
    try {
      const sweep = async (cycle: number) => {
        now.mockReturnValue(cycle * WORKDAY_SWEEP_CYCLE_MS + 60_000);
        const res = await new WorkdayService().scrape(new ScraperInputDto({ location: 'India', resultsWanted: 40 }));
        return res.jobs.map((j: any) => j.title as string);
      };
      const first = await sweep(1000);
      const second = await sweep(1001);
      expect(first).toHaveLength(40);
      expect(second).toHaveLength(40);
      // Newest three every time.
      expect(first.slice(0, 3)).toEqual(['Role 0', 'Role 1', 'Role 2']);
      expect(second.slice(0, 3)).toEqual(['Role 0', 'Role 1', 'Role 2']);
      // The older-jobs windows don't overlap.
      const older = (t: string[]) => new Set(t.slice(3));
      expect([...older(first)].filter((t) => older(second).has(t))).toEqual([]);
    } finally {
      now.mockRestore();
    }
  });

  it('asks a rate-limited tenant once more instead of skipping it', async () => {
    let probes = 0;
    mockPost.mockImplementation(async (url: string, body: any) => {
      const company = url.split('/wday/cxs/')[1].split('/')[0];
      if (company !== 'salesforce') return { status: 404, data: {} };
      if (body.limit === 1) return ++probes === 1 ? { status: 429, data: {} } : { status: 200, data: { facets: SALESFORCE_FACETS } };
      return { status: 200, data: { jobPostings: page(2, body).map((i) => ({ title: `Role ${i}`, externalPath: `/job/x/Role-${i}_JR${i}` })) } };
    });
    mockGet.mockResolvedValue({ data: { jobPostingInfo: { jobDescription: '<p>d</p>' } } });
    const res = await new WorkdayService().scrape(new ScraperInputDto({ location: 'India', resultsWanted: 10 }));
    expect(probes).toBe(2);
    expect(res.jobs).toHaveLength(2);
  });
});

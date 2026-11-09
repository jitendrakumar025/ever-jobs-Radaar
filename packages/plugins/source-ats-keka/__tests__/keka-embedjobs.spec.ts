import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { DescriptionFormat, ScraperInputDto } from '@ever-jobs/models';

const mockGet = jest.fn();
jest.mock('@ever-jobs/common', () => {
  const actual = jest.requireActual('@ever-jobs/common');
  return { ...actual, createHttpClient: jest.fn(() => ({ get: mockGet, setHeaders: jest.fn() })) };
});

import { KekaService } from '../src';
import { extractKekaOrgId, parseKekaJobLocations } from '../src/keka.constants';

/** Real responses from cars24.keka.com, captured 2026-11-06 (descriptions trimmed). */
const FX = path.join(__dirname, 'fixtures');
const SHELL = fs.readFileSync(path.join(FX, 'keka-careers-shell.html'), 'utf8');
const JOBS = JSON.parse(fs.readFileSync(path.join(FX, 'keka-embedjobs-active.json'), 'utf8'));
const INFO = JSON.parse(fs.readFileSync(path.join(FX, 'keka-careerportalinfo.json'), 'utf8'));
const ORG = '97b60e0e-c2f6-4215-89a8-84d29118b028';

function http404() { const e: any = new Error('Request failed with status code 404'); e.response = { status: 404 }; return e; }

describe('Keka embedjobs feed (Spec 5027)', () => {
  beforeEach(() => mockGet.mockReset());

  it('extracts the org id from the live careers shell', () => {
    expect(extractKekaOrgId(SHELL)).toBe(ORG);
    expect(extractKekaOrgId('<html>TenantNotFound</html>')).toBeNull();
  });

  it('extracts the org id from the standard Keka careers app (org logo path, athenainfonomics template)', () => {
    const html = '<a id="home" class="navbar-brand mt-0"><img class="org-logo w-50" alt="Keka Hire" src="/ats/documents/62e62fb4-aefd-4262-89d4-79d1561f2e13/orglogo/0650097065234ab9a43159a8fc2dfc81.png"></a>';
    expect(extractKekaOrgId(html)).toBe('62e62fb4-aefd-4262-89d4-79d1561f2e13');
  });

  it('parses jobLocations whether it arrives as an array or a JSON string', () => {
    const arr = [{ city: 'Gurugram', state: 'HR', countryCode: 'IN', countryName: 'India' }];
    expect(parseKekaJobLocations(arr)).toEqual({ city: 'Gurugram', state: 'HR', country: 'India' });
    expect(parseKekaJobLocations(JSON.stringify(arr))).toEqual({ city: 'Gurugram', state: 'HR', country: 'India' });
    expect(parseKekaJobLocations('not json')).toBeNull();
    expect(parseKekaJobLocations([])).toBeNull();
  });

  it('scrape(): shell → org id → active jobs + portal info, with no per-job detail fetch', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === 'https://cars24.keka.com/careers/') return { data: SHELL };
      if (url === `https://cars24.keka.com/careers/api/embedjobs/default/active/${ORG}`) return { data: JOBS };
      if (url === 'https://cars24.keka.com/careers/api/organization/default/careerportalinfo') return { data: INFO };
      throw http404();
    });

    const res = await new KekaService().scrape(new ScraperInputDto({ companySlug: 'cars24', descriptionFormat: DescriptionFormat.PLAIN }));

    expect(res.jobs).toHaveLength(2);
    const job = res.jobs[0];
    expect(job.title).toBe('Automotive Pricing Analyst');
    expect(job.companyName).toBe('Cars24');
    expect(job.companyUrl).toBe('https://www.cars24.ae/');
    expect(job.jobUrl).toBe('https://cars24.keka.com/careers/jobdetails/6106');
    expect(job.location).toMatchObject({ city: 'Dubai', country: 'United Arab Emirates' });
    expect((job.description ?? '').length).toBeGreaterThan(200);
    expect(job.description).not.toContain('<div');
    expect(job.datePosted).toBe('2026-10-12');
    const requested = mockGet.mock.calls.map(c => c[0]);
    expect(requested.some((u: string) => u.includes('/jobdetails/'))).toBe(false);
  });

  it('unknown tenant (TenantNotFound shell) falls back to the legacy feeds and returns nothing', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.endsWith('/careers/')) return { data: '<html>redirected</html>' };
      throw http404();
    });
    const res = await new KekaService().scrape(new ScraperInputDto({ companySlug: 'no-such-tenant' }));
    expect(res.jobs).toEqual([]);
  });
});

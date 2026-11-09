import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { CompensationInterval, DescriptionFormat, JobType, ScraperInputDto } from '@ever-jobs/models';

const mockGet = jest.fn();
jest.mock('@ever-jobs/common', () => {
  const actual = jest.requireActual('@ever-jobs/common');
  return { ...actual, randomSleep: jest.fn().mockResolvedValue(undefined), createHttpClient: jest.fn(() => ({ get: mockGet, setHeaders: jest.fn() })) };
});

import { DoverService } from '../src';

/** Trimmed live responses for Peakflo (jobs.dover.com, 2026-11-07). */
const FX = path.join(__dirname, 'fixtures');
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(FX, f), 'utf8'));
const TENANT = read('dover-careers-page-slug.json');
const GROUPS = read('dover-job-groups.json');
const PORTAL: Record<string, any> = Object.fromEntries(
  fs.readdirSync(FX).filter(f => f.startsWith('dover-portal-job-')).map(f => [f.slice('dover-portal-job-'.length, -5), read(f)]),
);
const API = 'https://jobs.dover.com/api/v1';
const notFound = () => { const e: any = new Error('Request failed with status code 404'); e.response = { status: 404 }; return e; };

function serve(overrides: { portal?: (id: string) => any } = {}) {
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${API}/careers-page-slug/peakflo`) return { data: TENANT };
    if (url.startsWith(`${API}/careers-page-slug/`)) throw notFound();
    if (url === `${API}/job-groups/${TENANT.id}/job-groups`) return { data: GROUPS };
    const m = url.match(/application-portal-job\/(.+)$/);
    if (m) {
      if (overrides.portal) return overrides.portal(m[1]);
      if (PORTAL[m[1]]) return { data: PORTAL[m[1]] };
      throw notFound();
    }
    throw notFound();
  });
}

describe('DoverService careers-page protocol (Spec 5031)', () => {
  beforeEach(() => mockGet.mockReset());

  it('slug → client id → published jobs → full details (sample/draft jobs dropped)', async () => {
    serve();
    const res = await new DoverService().scrape(new ScraperInputDto({ companySlug: 'peakflo', descriptionFormat: DescriptionFormat.PLAIN }));
    const published = GROUPS[0].jobs.filter((j: any) => j.is_published !== false && !j.is_sample);
    expect(res.jobs).toHaveLength(published.length);
    expect(res.jobs.map(j => j.title)).not.toContain('Sample job');
    expect(res.jobs.map(j => j.title)).not.toContain('Draft job');
    expect(mockGet.mock.calls.map(c => c[0])).not.toContain('https://app.dover.com/api/v1/careers-page/peakflo');
  });

  it('maps an India internship: public URL, company website, INR pay, internship type, description', async () => {
    serve();
    const res = await new DoverService().scrape(new ScraperInputDto({ companySlug: 'peakflo', descriptionFormat: DescriptionFormat.PLAIN }));
    const intern = res.jobs.find(j => /Intern/.test(j.title))!;
    const raw = PORTAL[intern.atsId!];
    expect(intern.jobUrl).toBe(`https://jobs.dover.com/peakflo/${raw.id}`);
    expect(intern.companyName).toBe('Peakflo');
    expect(intern.companyUrl).toBe(`https://${raw.client_domain}`);
    expect(intern.jobType).toEqual([JobType.INTERNSHIP]);
    expect(intern.compensation).toMatchObject({ currency: 'INR', interval: CompensationInterval.YEARLY, minAmount: raw.compensation.lower_bound });
    expect(intern.location).toMatchObject({ country: 'IN' });
    expect(intern.isRemote).toBe(true);
    expect((intern.description ?? '').length).toBeGreaterThan(300);
    expect(intern.description).not.toContain('<li>');
    expect(intern.datePosted).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('skips jobs whose detail says active: false, keeps others when one detail fails', async () => {
    const ids = Object.keys(PORTAL);
    serve({ portal: (id) => {
      if (id === ids[0]) return { data: { ...PORTAL[id], active: false } };
      if (id === ids[1]) throw new Error('Request failed with status code 503');
      return { data: PORTAL[id] };
    } });
    const res = await new DoverService().scrape(new ScraperInputDto({ companySlug: 'peakflo' }));
    expect(res.jobs.map(j => j.atsId)).not.toContain(ids[0]);
    const failed = res.jobs.find(j => j.atsId === ids[1])!;
    expect(failed).toBeDefined();
    expect(failed.description).toBeNull();
  });

  it('honours resultsWanted before fetching details', async () => {
    serve();
    const res = await new DoverService().scrape(new ScraperInputDto({ companySlug: 'peakflo', resultsWanted: 1 }));
    expect(res.jobs).toHaveLength(1);
    expect(mockGet.mock.calls.filter(c => /application-portal-job/.test(c[0]))).toHaveLength(1);
  });

  it('accepts a jobs.dover.com / app.dover.com board URL as the tenant', async () => {
    serve();
    const res = await new DoverService().scrape(new ScraperInputDto({ companyUrl: 'https://app.dover.com/jobs/peakflo' } as any));
    expect(res.jobs.length).toBeGreaterThan(0);
  });

  it('an unknown slug falls back to the legacy paths and returns nothing', async () => {
    serve();
    const res = await new DoverService().scrape(new ScraperInputDto({ companySlug: 'no-such-company' }));
    expect(res.jobs).toEqual([]);
  });

  it('checkLiveness: 404 or active:false → expired, active → active', async () => {
    const id = Object.keys(PORTAL)[0];
    const svc = new DoverService();
    mockGet.mockResolvedValueOnce({ status: 200, data: PORTAL[id] });
    expect(await svc.checkLiveness({ url: 'x', sourceJobId: `dover-${id}` })).toMatchObject({ result: 'active', code: 'ats_listed' });
    mockGet.mockResolvedValueOnce({ status: 200, data: { ...PORTAL[id], active: false } });
    expect(await svc.checkLiveness({ url: `https://jobs.dover.com/peakflo/${id}` })).toMatchObject({ result: 'expired' });
    mockGet.mockResolvedValueOnce({ status: 404, data: { detail: 'Not found.' } });
    expect(await svc.checkLiveness({ url: 'x', sourceJobId: `dover-${id}` })).toMatchObject({ result: 'expired', code: 'ats_not_found' });
    expect(await svc.checkLiveness({ url: 'https://example.com/x' })).toBeNull();
  });
});

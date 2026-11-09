import 'reflect-metadata';
import { JobType, ScraperInputDto } from '@ever-jobs/models';

const mockGet = jest.fn();
jest.mock('@ever-jobs/common', () => {
  const actual = jest.requireActual('@ever-jobs/common');
  return { ...actual, createHttpClient: jest.fn(() => ({ get: mockGet, setHeaders: jest.fn() })) };
});

import { HimalayasService } from '../src';

/** Shape of /jobs/api/search?country=India items (captured 2026-11-06). */
const job = (n: number, restr: string[] = []) => ({
  title: `Role ${n}`, companyName: 'TATA AIG General Insurance', companySlug: 'tata-aig', employmentType: 'Full Time',
  locationRestrictions: restr, timezoneRestrictions: [], categories: [], description: '<p>Role description long enough.</p>',
  pubDate: 1793900000, expiryDate: 1796500000, applicationLink: `https://himalayas.app/companies/tata-aig/jobs/role-${n}`, guid: `g-${n}`,
});

describe('HimalayasService country search (Spec 5027)', () => {
  beforeEach(() => mockGet.mockReset());

  it('uses /jobs/api/search?country=India&page=N when the location is a country', async () => {
    mockGet
      .mockResolvedValueOnce({ data: { totalCount: 6671, jobs: Array.from({ length: 20 }, (_, i) => job(i, i === 0 ? ['India'] : [])) } })
      .mockResolvedValueOnce({ data: { totalCount: 6671, jobs: Array.from({ length: 20 }, (_, i) => job(20 + i)) } });

    const res = await new HimalayasService().scrape(new ScraperInputDto({ location: 'India', resultsWanted: 30 }));

    expect(mockGet.mock.calls[0][0]).toBe('https://himalayas.app/jobs/api/search');
    expect(mockGet.mock.calls[0][1].params).toEqual({ country: 'India', page: 1 });
    expect(mockGet.mock.calls[1][1].params).toEqual({ country: 'India', page: 2 });
    expect(res.jobs).toHaveLength(30);
    // Spec 5028: expiryDate (unix seconds) → ISO validThrough
    expect(res.jobs[0].validThrough).toBe(new Date(1796500000 * 1000).toISOString());
  });

  it('passes the search term as q', async () => {
    mockGet.mockResolvedValueOnce({ data: { jobs: [job(1)] } });
    await new HimalayasService().scrape(new ScraperInputDto({ location: 'India', searchTerm: 'react', resultsWanted: 5 }));
    expect(mockGet.mock.calls[0][1].params).toEqual({ country: 'India', page: 1, q: 'react' });
  });

  it('internship request searches q=intern and keeps only intern roles (Spec 5033)', async () => {
    const intern = { ...job(1), title: 'Data Science Intern', employmentType: 'Intern' };
    const fullTime = { ...job(2), title: 'Internal Tools Engineer' };
    mockGet.mockResolvedValueOnce({ data: { jobs: [intern, fullTime] } });
    const res = await new HimalayasService().scrape(new ScraperInputDto({ location: 'India', jobType: JobType.INTERNSHIP, resultsWanted: 5 }));
    expect(mockGet.mock.calls[0][1].params).toEqual({ country: 'India', page: 1, q: 'intern' });
    expect(res.jobs.map((j) => j.title)).toEqual(['Data Science Intern']);
    expect(res.jobs[0].jobType).toEqual([JobType.INTERNSHIP]);
  });

  it('keeps the browse feed for no / non-country locations', async () => {
    mockGet.mockResolvedValueOnce({ data: { jobs: [] } });
    await new HimalayasService().scrape(new ScraperInputDto({ resultsWanted: 5 }));
    expect(mockGet.mock.calls[0][0]).toBe('https://himalayas.app/jobs/api');

    mockGet.mockReset();
    mockGet.mockResolvedValueOnce({ data: { jobs: [] } });
    await new HimalayasService().scrape(new ScraperInputDto({ location: 'Remote', resultsWanted: 5 }));
    expect(mockGet.mock.calls[0][0]).toBe('https://himalayas.app/jobs/api');
  });
});

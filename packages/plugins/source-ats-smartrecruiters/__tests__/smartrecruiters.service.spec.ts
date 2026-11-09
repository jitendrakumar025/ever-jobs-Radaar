import 'reflect-metadata';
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

import { SmartRecruitersService } from '../src';

const LIST = 'https://api.smartrecruiters.com/v1/companies/BoschGroup/postings';

/** Shapes captured live 2026-11-06 (BoschGroup): the list has no jobAd, the detail has it plus postingUrl. */
const listItem = (id: string) => ({
  id, name: `Backend Developer ${id}`, releasedDate: '2026-11-04T10:00:00Z',
  ref: `${LIST}/${id}`, company: { name: 'Bosch Group' },
  location: { city: 'Bangalore', region: 'KA', country: 'in', remote: false },
  typeOfEmployment: { label: 'Full-time' },
});
const detail = (id: string) => ({
  ...listItem(id),
  postingUrl: `https://jobs.smartrecruiters.com/BoschGroup/${id}-backend-developer`,
  applyUrl: `https://jobs.smartrecruiters.com/BoschGroup/${id}-backend-developer?oga=true`,
  jobAd: { sections: {
    jobDescription: { text: '<p>Build backend services for connected mobility.</p>' },
    qualifications: { text: '<ul><li>5+ years Java</li></ul>' },
    additionalInformation: { text: '<p>Hybrid, Bangalore.</p>' },
  } },
});

describe('SmartRecruitersService (Spec 5027)', () => {
  beforeEach(() => mockGet.mockReset());

  it('hydrates each posting from the detail endpoint: description + human URL', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith(`${LIST}?`)) return { data: { content: [listItem('1'), listItem('2')] } };
      const id = url.split('/').pop()!;
      return { data: detail(id) };
    });

    const res = await new SmartRecruitersService().scrape(
      new ScraperInputDto({ companySlug: 'BoschGroup', resultsWanted: 10, descriptionFormat: DescriptionFormat.PLAIN }),
    );

    expect(res.jobs).toHaveLength(2);
    const job = res.jobs[0];
    expect(job.description).toContain('Build backend services');
    expect(job.description).toContain('5+ years Java');
    expect(job.jobUrl).toBe('https://jobs.smartrecruiters.com/BoschGroup/1-backend-developer');
    expect(job.jobUrl).not.toContain('api.smartrecruiters.com');
    expect(job.applyUrl).toContain('?oga=true');
    expect(job.employmentType).toBe('Full-time');
  });

  it('keeps the listed job (with a human fallback URL) when its detail request fails', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith(`${LIST}?`)) return { data: { content: [listItem('1'), listItem('2')] } };
      if (url.endsWith('/2')) throw new Error('Request failed with status code 500');
      return { data: detail('1') };
    });

    const res = await new SmartRecruitersService().scrape(new ScraperInputDto({ companySlug: 'BoschGroup', resultsWanted: 10 }));

    expect(res.jobs).toHaveLength(2);
    const fallback = res.jobs.find(j => j.id === 'sr-2')!;
    expect(fallback.description).toBeNull();
    expect(fallback.jobUrl).toBe('https://jobs.smartrecruiters.com/BoschGroup/2');
  });

  it('adds &country=in when the location names India, and nothing for free-text locations', async () => {
    mockGet.mockResolvedValue({ data: { content: [] } });
    await new SmartRecruitersService().scrape(new ScraperInputDto({ companySlug: 'BoschGroup', location: 'India' }));
    expect(mockGet.mock.calls[0][0]).toContain('&country=in');

    mockGet.mockClear();
    await new SmartRecruitersService().scrape(new ScraperInputDto({ companySlug: 'BoschGroup', location: 'Bengaluru, KA' }));
    expect(mockGet.mock.calls[0][0]).not.toContain('country=');
  });

  it('never filters by the DTO default country (USA)', async () => {
    mockGet.mockResolvedValue({ data: { content: [] } });
    await new SmartRecruitersService().scrape(new ScraperInputDto({ companySlug: 'BoschGroup' }));
    expect(mockGet.mock.calls[0][0]).not.toContain('country=');
  });
});

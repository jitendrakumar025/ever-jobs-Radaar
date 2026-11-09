import 'reflect-metadata';
import { JobType, ScraperInputDto } from '@ever-jobs/models';

const mockGet = jest.fn();
jest.mock('@ever-jobs/common', () => {
  const actual = jest.requireActual('@ever-jobs/common');
  return {
    ...actual,
    createHttpClient: jest.fn(() => ({ get: mockGet, setHeaders: jest.fn() })),
    randomSleep: jest.fn(async () => undefined),
  };
});

import { NaukriService, naukriSearchTerm } from '../src/naukri.service';

const job = (jobId: string, title: string, tagsAndSkills = '') => ({
  jobId, title, companyName: 'Acme', jdURL: `/job-listings-${jobId}`, tagsAndSkills, placeholders: [],
  jobDescription: 'Role description', footerPlaceholderLabel: '1 Day Ago',
});

describe('Naukri internship mode (Spec 5033)', () => {
  beforeEach(() => mockGet.mockReset());

  it('naukriSearchTerm searches "internship" only when no term is given', () => {
    expect(naukriSearchTerm({ jobType: JobType.INTERNSHIP })).toBe('internship');
    expect(naukriSearchTerm({ jobType: JobType.INTERNSHIP, searchTerm: 'react intern' })).toBe('react intern');
    expect(naukriSearchTerm({ jobType: JobType.FULL_TIME })).toBe('');
    expect(naukriSearchTerm({})).toBe('');
  });

  it('keeps intern-titled or intern-tagged jobs and tags them INTERNSHIP', async () => {
    mockGet
      .mockResolvedValueOnce({ status: 200, data: { jobDetails: [
        job('1', 'Marketing Intern'),
        job('2', 'Graduate Analyst', 'Internship, Excel'),
        job('3', 'Senior Java Developer', 'Java, Spring'),
        job('4', 'International Sales Manager'),
      ] } })
      .mockResolvedValueOnce({ status: 200, data: { jobDetails: [] } });

    const res = await new NaukriService().scrape(new ScraperInputDto({ jobType: JobType.INTERNSHIP, location: 'India', resultsWanted: 10 }));

    expect(mockGet.mock.calls[0][1].params).toMatchObject({ keyword: 'internship', k: 'internship', seoKey: 'internship-jobs' });
    expect(res.jobs.map((j) => j.title)).toEqual(['Marketing Intern', 'Graduate Analyst']);
    expect(res.jobs.every((j) => j.jobType?.[0] === JobType.INTERNSHIP)).toBe(true);
  });
});

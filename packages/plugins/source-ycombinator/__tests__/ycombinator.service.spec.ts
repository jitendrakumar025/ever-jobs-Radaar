import 'reflect-metadata';
import { DescriptionFormat, ScraperInputDto, Site } from '@ever-jobs/models';

const mockGet = jest.fn();
jest.mock('@ever-jobs/common', () => {
  const actual = jest.requireActual('@ever-jobs/common');
  return {
    ...actual,
    randomSleep: jest.fn().mockResolvedValue(undefined),
    createHttpClient: jest.fn(() => ({ get: mockGet, setHeaders: jest.fn() })),
  };
});

import { YCombinatorService } from '../src';

/** An Inertia page as YC serves it: props JSON, HTML-escaped, in `data-page`. */
const inertia = (component: string, props: unknown) =>
  `<div id="app" data-page="${JSON.stringify({ component, props }).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></div>`;

const posting = (id: number, location: string) => ({
  id, title: `Role ${id}`, location, type: 'Full-time', salaryRange: '',
  companyName: 'Acme', companyUrl: '/companies/acme', companyBatchName: 'S24', companyOneLiner: 'Tools',
});

describe('YCombinator location pages (Spec 5037)', () => {
  beforeEach(() => mockGet.mockReset());

  it('reads the India page and its India role pages, puts India jobs first, then fetches details', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === 'https://www.ycombinator.com/jobs/location/india') {
        return { status: 200, data: inertia('WaasJobListingsPage', {
          jobPostings: [posting(1, 'Remote (US)'), posting(2, 'Bengaluru, KA, IN')],
          sidebarLinks: [['Software Engineer', '/jobs/role/software-engineer/india'], ['Elsewhere', '/jobs/role/designer/san-francisco']],
        }) };
      }
      if (url === 'https://www.ycombinator.com/jobs/role/software-engineer/india') {
        return { status: 200, data: inertia('WaasJobListingsPage', { jobPostings: [posting(2, 'Bengaluru, KA, IN'), posting(3, 'IN')] }) };
      }
      const detail = url.match(/workatastartup\.com\/jobs\/(\d+)$/);
      if (detail) {
        return { status: 200, data: inertia('JobDetailPage', { job: { id: Number(detail[1]), descriptionHtml: `<p>${'Build it. '.repeat(40)}</p>` }, company: { name: 'Acme', slug: 'acme' } }) };
      }
      return { status: 404, data: '' };
    });

    const res = await new YCombinatorService().scrape(new ScraperInputDto({ location: 'India', resultsWanted: 10, descriptionFormat: DescriptionFormat.PLAIN }));

    const urls = mockGet.mock.calls.map(([u]) => u);
    expect(urls).toContain('https://www.ycombinator.com/jobs/role/software-engineer/india');
    expect(urls).not.toContain('https://www.ycombinator.com/jobs/role/designer/san-francisco');
    expect(urls.filter((u: string) => u.includes('workatastartup.com/jobs/'))).toHaveLength(3);
    // India-named postings first, the US-remote one last; duplicates across pages once.
    expect(res.jobs.map((j) => j.title)).toEqual(['Role 2', 'Role 3', 'Role 1']);
    expect(res.jobs[0].site).toBe(Site.YCOMBINATOR);
    expect(res.jobs[0].description).toMatch(/Build it\./);
  });

  it('falls back to the worldwide sample when the location page has nothing', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.includes('/jobs/location/')) return { status: 404, data: '' };
      if (url === 'https://www.workatastartup.com/jobs') return { status: 200, data: inertia('JobsPage', { jobs: [{ id: 9, title: 'Role 9', location: 'Remote' }] }) };
      return { status: 200, data: inertia('JobDetailPage', { job: { id: 9 } }) };
    });
    const res = await new YCombinatorService().scrape(new ScraperInputDto({ location: 'Atlantis', resultsWanted: 5 }));
    expect(res.jobs.map((j) => j.title)).toEqual(['Role 9']);
  });
});

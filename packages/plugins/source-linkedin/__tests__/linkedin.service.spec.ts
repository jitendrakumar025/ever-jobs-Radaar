import 'reflect-metadata';
import { ScraperInputDto, Site } from '@ever-jobs/models';

const mockGet = jest.fn();
jest.mock('@ever-jobs/common', () => {
  const actual = jest.requireActual('@ever-jobs/common');
  return {
    ...actual,
    createHttpClient: jest.fn(() => ({ get: mockGet, setHeaders: jest.fn() })),
    randomSleep: jest.fn(() => Promise.resolve()),
  };
});

import { LinkedInService } from '../src';
import { descriptionConcurrency, MAX_DESCRIPTION_CONCURRENCY } from '../src/linkedin.service';

const SEARCH_PATH = '/jobs-guest/jobs/api/seeMoreJobPostings/search';

function searchPage(count: number): string {
  const cards = Array.from({ length: count }, (_, i) => `
    <li><div class="base-search-card">
      <a class="base-card__full-link" href="https://in.linkedin.com/jobs/view/job-${i}?trk=x"></a>
      <h3 class="base-search-card__title">Job ${i}</h3>
      <h4 class="base-search-card__subtitle"><a href="https://www.linkedin.com/company/acme">Acme</a></h4>
      <span class="job-search-card__location">Pune</span>
      <time datetime="2026-11-10"></time>
    </div></li>`);
  return `<ul>${cards.join('')}</ul>`;
}

/** Serves one search page, then job pages that resolve after a tick while counting overlap. */
function serve(jobs: number, failing: Set<string> = new Set()) {
  const stats = { inFlight: 0, maxInFlight: 0, viewed: [] as string[] };
  mockGet.mockImplementation(async (url: string) => {
    if (url.endsWith(SEARCH_PATH)) return { data: searchPage(jobs) };
    stats.inFlight++;
    stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
    await new Promise((r) => setTimeout(r, 5));
    stats.inFlight--;
    const id = url.split('/').pop()!;
    stats.viewed.push(id);
    if (failing.has(id)) throw new Error('Request failed with status code 999');
    return { data: `<div class="show-more-less-html__markup"><p>About ${id}</p></div>` };
  });
  return stats;
}

function input(proxies?: string[]): ScraperInputDto {
  return new ScraperInputDto({
    siteType: [Site.LINKEDIN],
    searchTerm: 'seo',
    resultsWanted: 8,
    linkedinFetchDescription: true,
    ...(proxies ? { proxies } : {}),
  });
}

const tenProxies = Array.from({ length: 10 }, (_, i) => `http://u:p@dc.example.com:${10001 + i}`);

describe('descriptionConcurrency', () => {
  it('stays sequential without at least two real proxies', () => {
    expect(descriptionConcurrency(undefined)).toBe(1);
    expect(descriptionConcurrency([])).toBe(1);
    expect(descriptionConcurrency(['http://u:p@one:1'])).toBe(1);
    expect(descriptionConcurrency(['localhost', 'http://u:p@one:1'])).toBe(1);
  });

  it('uses one worker per proxy up to the cap', () => {
    expect(descriptionConcurrency(tenProxies.slice(0, 3))).toBe(3);
    expect(descriptionConcurrency(tenProxies)).toBe(MAX_DESCRIPTION_CONCURRENCY);
  });
});

describe('LinkedInService description fetch', () => {
  beforeEach(() => mockGet.mockReset());

  it('fetches descriptions in parallel across a proxy pool and keeps job order', async () => {
    const stats = serve(8);
    const response = await new LinkedInService().scrape(input(tenProxies));

    expect(stats.maxInFlight).toBe(MAX_DESCRIPTION_CONCURRENCY);
    expect(stats.viewed).toHaveLength(8);
    expect(response.jobs.map((j) => j.title)).toEqual(Array.from({ length: 8 }, (_, i) => `Job ${i}`));
    response.jobs.forEach((job, i) => expect(job.description).toContain(`About job-${i}`));
  });

  it('fetches one page at a time without proxies', async () => {
    const stats = serve(8);
    const response = await new LinkedInService().scrape(input());

    expect(stats.maxInFlight).toBe(1);
    expect(response.jobs.every((j) => j.description)).toBe(true);
  });

  it('keeps going when some description pages fail', async () => {
    serve(8, new Set(['job-2', 'job-5']));
    const response = await new LinkedInService().scrape(input(tenProxies));

    expect(response.jobs).toHaveLength(8);
    expect(response.jobs.filter((j) => j.description).map((j) => j.title))
      .toEqual(['Job 0', 'Job 1', 'Job 3', 'Job 4', 'Job 6', 'Job 7']);
  });
});

import 'reflect-metadata';
import { JobType, ScraperInputDto, Site } from '@ever-jobs/models';

const mockGet = jest.fn();
jest.mock('@ever-jobs/common', () => {
  const actual = jest.requireActual('@ever-jobs/common');
  return {
    ...actual,
    randomSleep: jest.fn().mockResolvedValue(undefined),
    createHttpClient: jest.fn(() => ({ get: mockGet, setHeaders: jest.fn() })),
  };
});

import { WellfoundService } from '../src';
import { mapListing, parseWellfoundPage, rotatingPages } from '../src/wellfound.service';
import { WELLFOUND_CYCLE_MS } from '../src/wellfound.constants';

const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);

/** A location page shaped like wellfound.com/location/india (2026-11-19): Apollo cache in __NEXT_DATA__. */
function page(listings: Array<Record<string, unknown>>, opts: { pageCount?: number; startup?: string } = {}): string {
  const data: Record<string, unknown> = {
    ROOT_QUERY: {
      __typename: 'Query',
      'seoLandingPageJobSearchResults({"location":"india","page":1})': {
        __typename: 'Results', totalJobCount: 5284, totalStartupCount: 1994, perPage: 20, pageCount: opts.pageCount ?? 100,
      },
    },
    'StartupResult:1': {
      __typename: 'StartupResult', id: '1', name: opts.startup ?? 'Acme Labs', slug: 'acme-labs', highConcept: 'Tools for builders',
      highlightedJobListings: listings.map((l) => ({ __ref: `JobListingSearchResult:${l.id}` })),
    },
  };
  for (const l of listings) data[`JobListingSearchResult:${l.id}`] = { __typename: 'JobListingSearchResult', ...l };
  const next = { props: { pageProps: { apolloState: { data } } } };
  return `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(next)}</script></body></html>`;
}

const listing = (id: number, extra: Record<string, unknown> = {}) => ({
  id: String(id), title: `Engineer ${id}`, slug: `engineer-${id}`, description: 'Build things. '.repeat(30),
  jobType: 'full-time', locationNames: ['Bengaluru'], remote: false, compensation: '₹10L – ₹20L • 0.1% – 0.5%',
  liveStartAt: now() - 2 * DAY, ...extra,
});

describe('Wellfound location pages (Spec 5037)', () => {
  beforeEach(() => mockGet.mockReset());

  it('parses listings with their company and the page count', () => {
    const parsed = parseWellfoundPage(page([listing(1), listing(2)]))!;
    expect(parsed.jobs.map((j) => j.listing.id)).toEqual(['1', '2']);
    expect(parsed.jobs[0].startup.name).toBe('Acme Labs');
    expect(parsed.pageCount).toBe(100);
    expect(parsed.totalJobCount).toBe(5284);
    expect(parseWellfoundPage('<html>Just a moment...</html>')).toBeNull();
  });

  it('maps a listing: url, company, location, remote scope, posted date; skips co-founder posts', () => {
    const post = mapListing(listing(7, { remote: true, acceptedRemoteLocationNames: ['India'] }), { name: 'Acme Labs', slug: 'acme-labs' })!;
    expect(post.id).toBe('wf-7');
    expect(post.site).toBe(Site.WELLFOUND);
    expect(post.jobUrl).toBe('https://wellfound.com/jobs/7-engineer-7');
    expect(post.companyName).toBe('Acme Labs');
    expect(post.companyUrl).toBe('https://wellfound.com/company/acme-labs');
    expect(post.isRemote).toBe(true);
    expect(JSON.stringify(post.location)).toMatch(/Bengaluru/);
    expect(JSON.stringify(post.location)).toMatch(/Remote \(India\)/);
    expect(post.jobType).toEqual([JobType.FULL_TIME]);
    expect(post.description).toMatch(/^Build things/);
    expect(post.datePosted).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(mapListing(listing(8, { jobType: 'cofounder' }), { name: 'Acme Labs' })).toBeNull();
    expect(mapListing(listing(9, { title: '' }), { name: 'Acme Labs' })).toBeNull();
  });

  it('moves its page window on every cycle and wraps at the page count', () => {
    expect(rotatingPages(0, 3, 10)).toEqual([1, 2, 3]);
    expect(rotatingPages(1, 3, 10)).toEqual([4, 5, 6]);
    expect(rotatingPages(3, 3, 10)).toEqual([10, 1, 2]);
    expect(rotatingPages(7, 5, 2)).toEqual([1, 2]);
  });

  it('reads this cycle\'s pages, skips stale listings, and needs a location', async () => {
    // Cycle 250005 (early 2027): 2 pages a cycle over 100 pages starts at page 11.
    const spy = jest.spyOn(Date, 'now').mockReturnValue(250005 * WELLFOUND_CYCLE_MS + 1000);
    try {
      mockGet.mockImplementation(async (url: string) => ({
        status: 200,
        data: page([
          listing(Number(url.match(/page=(\d+)/)?.[1] ?? 1) * 10),
          listing(Number(url.match(/page=(\d+)/)?.[1] ?? 1) * 10 + 1, { liveStartAt: now() - 400 * DAY }),
        ]),
      }));
      const res = await new WellfoundService().scrape(new ScraperInputDto({ location: 'India', resultsWanted: 100 }));
      // 100 wanted ≈ 2 pages; the 400-day-old listing on each page is skipped.
      expect(mockGet.mock.calls.map(([u]) => u)).toEqual([
        'https://wellfound.com/location/india?page=11', 'https://wellfound.com/location/india?page=12',
      ]);
      expect(res.jobs.map((j) => j.id)).toEqual(['wf-110', 'wf-120']);

      mockGet.mockReset();
      expect((await new WellfoundService().scrape(new ScraperInputDto({ resultsWanted: 10 }))).jobs).toEqual([]);
      expect(mockGet).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('stops at a block page instead of pressing on', async () => {
    mockGet
      .mockResolvedValueOnce({ status: 200, data: page([listing(1)], { pageCount: 100 }) })
      .mockResolvedValueOnce({ status: 403, data: '<html>blocked</html>' })
      .mockResolvedValue({ status: 200, data: page([listing(3)]) });
    const res = await new WellfoundService().scrape(new ScraperInputDto({ location: 'India', resultsWanted: 150 }));
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(res.jobs).toHaveLength(1);
  });

  it('re-plans the window once a page reports fewer pages than assumed', async () => {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(250050 * WELLFOUND_CYCLE_MS);
    try {
      mockGet.mockImplementation(async (url: string) => ({ status: 200, data: page([listing(Number(url.match(/page=(\d+)/)?.[1] ?? 1))], { pageCount: 4 }) }));
      const res = await new WellfoundService().scrape(new ScraperInputDto({ location: 'Pune', resultsWanted: 50 }));
      // Planned on 100 pages (page 51), then re-planned on 4: cycle 250050 → page 3.
      expect(mockGet.mock.calls.map(([u]) => u)).toEqual([
        'https://wellfound.com/location/pune?page=51', 'https://wellfound.com/location/pune?page=3',
      ]);
      expect(res.jobs.map((j) => j.id)).toEqual(['wf-3']);
    } finally {
      spy.mockRestore();
    }
  });
});

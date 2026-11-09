import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { DescriptionFormat, ScraperInputDto } from '@ever-jobs/models';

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

import { TaleoService } from '../src';
import {
  cookieHeaderFrom, extractTaleoPortalId, mapTaleoRequisition, parseTaleoDescription,
} from '../src/taleo-enterprise';

/** Trimmed real responses from hyatt.taleo.net (section "1"), captured 2026-11-06. */
const fx = (f: string) => fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8');
const SEARCH_PAGE = fx('taleo-hyatt-jobsearch.html');
const SEARCH = JSON.parse(fx('taleo-hyatt-searchjobs.json'));
const DETAIL = fx('taleo-hyatt-jobdetail.html');

describe('Taleo Enterprise protocol (Spec 5027)', () => {
  beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); });

  it('extracts the portal id and session cookies', () => {
    expect(extractTaleoPortalId(SEARCH_PAGE)).toBe('460210089');
    expect(cookieHeaderFrom(['JSESSIONID=abc; Path=/; HttpOnly', 'locale=en; Path=/'])).toBe('JSESSIONID=abc; locale=en');
    expect(cookieHeaderFrom(undefined)).toBe('');
  });

  it('maps a requisition: title, contest no, JSON location column, date column', () => {
    const m = mapTaleoRequisition(SEARCH.requisitionList[0])!;
    expect(m.contestNo).toBe('AUS011088');
    expect(m.title).toContain('Director of Engineering');
    expect(m.location).toBe('Austin, TX, US');
    expect(m.datePosted).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(mapTaleoRequisition({ contestNo: 'x', column: [] })).toBeNull();
  });

  it('decodes the description from initialHistory, de-duplicating display/print copies', () => {
    const html = parseTaleoDescription(DETAIL)!;
    expect(html).toContain('Description');
    expect(html).toContain('Qualifications');
    expect(html.match(/Leadership Committee/g)?.length).toBe(1);
    expect(parseTaleoDescription('<html></html>')).toBeNull();
  });

  it('tolerates a literal "%" in the description (schneider.taleo.net regression)', () => {
    const block = '!*!<p>Earn 100% paid training and a $7,500 sign-on bonus for this driving role.</p>';
    const encoded = encodeURIComponent(`x!|!${block}!|!y`).replace('100%25', '100%');
    const html = parseTaleoDescription(`<input type="hidden" id="initialHistory" value="${encoded}">`);
    expect(html).toContain('100% paid training');
  });

  it('scrape(): search page → REST (portal + cookie) → detail pages', async () => {
    mockGet.mockImplementation(async (url: string) => url.includes('jobsearch.ftl')
      ? { data: SEARCH_PAGE, headers: { 'set-cookie': ['JSESSIONID=s1; Path=/'] } }
      : { data: DETAIL, headers: {} });
    mockPost.mockResolvedValue({ data: SEARCH });

    const res = await new TaleoService().scrape(new ScraperInputDto({ companySlug: 'hyatt:1', resultsWanted: 10, descriptionFormat: DescriptionFormat.PLAIN }));

    expect(mockGet.mock.calls[0][0]).toBe('https://hyatt.taleo.net/careersection/1/jobsearch.ftl?lang=en');
    expect(mockPost.mock.calls[0][0]).toBe('https://hyatt.taleo.net/careersection/rest/jobboard/searchjobs?lang=en&portal=460210089');
    expect(mockPost.mock.calls[0][2].headers.Cookie).toBe('JSESSIONID=s1');
    expect(mockPost.mock.calls[0][1].pageNo).toBe(1);
    expect(res.jobs).toHaveLength(3);
    const job = res.jobs[0];
    expect(job.companyName).toBe('Hyatt');
    expect(job.jobUrl).toBe('https://hyatt.taleo.net/careersection/1/jobdetail.ftl?job=AUS011088&lang=en');
    expect((job.description ?? '').length).toBeGreaterThan(500);
    expect(job.description).not.toContain('<p>');
  });

  it('scrape(): a section without a portal id (disabled/private) returns nothing without posting', async () => {
    mockGet.mockResolvedValue({ data: '<html>error</html>', headers: {} });
    const res = await new TaleoService().scrape(new ScraperInputDto({ companySlug: 'genpact:2' }));
    expect(res.jobs).toEqual([]);
    expect(mockPost).not.toHaveBeenCalled();
  });
});

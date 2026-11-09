import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { DescriptionFormat, ScraperInputDto } from '@ever-jobs/models';

const mockGet = jest.fn();
jest.mock('@ever-jobs/common', () => {
  const actual = jest.requireActual('@ever-jobs/common');
  return { ...actual, createHttpClient: jest.fn(() => ({ get: mockGet, setHeaders: jest.fn() })) };
});

import { ZohoRecruitService } from '../src';

/** Real `/jobs/Careers` pages (title + jobs input only) captured 2026-11-06. */
const fx = (f: string) => fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8');

describe('ZohoRecruitService (Spec 5027)', () => {
  beforeEach(() => mockGet.mockReset());

  it('accepts a full .in host as the slug and parses the openings', async () => {
    mockGet.mockResolvedValue({ data: fx('zoho-kissflow-in.html') });
    const res = await new ZohoRecruitService().scrape(new ScraperInputDto({
      companySlug: 'kissflow.zohorecruit.in', descriptionFormat: DescriptionFormat.PLAIN,
    }));
    expect(mockGet.mock.calls[0][0]).toBe('https://kissflow.zohorecruit.in/jobs/Careers');
    expect(res.jobs.length).toBeGreaterThan(0);
    const job = res.jobs[0];
    expect(job.title).toBe('Senior Product Consultant');
    expect(job.jobUrl.startsWith('https://kissflow.zohorecruit.in/jobs/Careers/')).toBe(true);
    // Title is the generic "Jobs at Careers", so the name falls back to the subdomain.
    expect(job.companyName).toBe('Kissflow');
  });

  it('drops Zoho demo "(Sample)" openings', async () => {
    mockGet.mockResolvedValue({ data: fx('zoho-infosys-in-sample.html') });
    const res = await new ZohoRecruitService().scrape(new ScraperInputDto({ companySlug: 'infosys.zohorecruit.in' }));
    expect(res.jobs).toEqual([]);
  });

  it('prefers the "Jobs at {Name}" page title over the subdomain for the company name', async () => {
    const page = fx('zoho-kissflow-in.html').replace(/<title>[^<]*<\/title>/, '<title>Jobs at Fashnear Technologies Pvt Ltd</title>');
    mockGet.mockResolvedValue({ data: page });
    const res = await new ZohoRecruitService().scrape(new ScraperInputDto({ companySlug: 'meesho' }));
    expect(mockGet.mock.calls[0][0]).toBe('https://meesho.zohorecruit.com/jobs/Careers');
    expect(res.jobs[0].companyName).toBe('Fashnear Technologies Pvt Ltd');
  });

  it('an empty board yields no jobs', async () => {
    mockGet.mockResolvedValue({ data: fx('zoho-airtel-in-empty.html') });
    const res = await new ZohoRecruitService().scrape(new ScraperInputDto({ companySlug: 'airtel.zohorecruit.in' }));
    expect(res.jobs).toEqual([]);
  });
});

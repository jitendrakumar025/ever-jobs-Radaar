import { JobPostDto, LocationDto, Site } from '@ever-jobs/models';
import { DedupHybridService, sameSiteTitleKey } from '../src/dedup-hybrid.service';

/** One company's job template: long enough for MinHash, identical apart from the role line. */
const TEMPLATE =
  'micro1 is hiring experts to help train frontier AI models. You will review model outputs, write high quality ' +
  'reference answers and grade reasoning step by step. Fully remote, flexible hours, weekly payouts, no minimum ' +
  'commitment. Strong written English and a degree in the field are required. Apply with your CV and portfolio.';

function job(id: string, title: string, site: Site, description = TEMPLATE, company = 'micro1'): JobPostDto {
  return new JobPostDto({
    id,
    title,
    companyName: company,
    jobUrl: `https://example.com/${site}/${id}`,
    site,
    location: new LocationDto({ country: 'India' }),
    description,
  });
}

describe('same-site title guard', () => {
  const service = new DedupHybridService();

  it('keeps one site\'s postings apart when only the bracketed speciality differs', async () => {
    const out = await service.dedup([
      job('1', 'AI Trainer (Life Sciences)', Site.HIMALAYAS),
      job('2', 'AI Trainer (Physical Sciences)', Site.HIMALAYAS),
      job('3', 'AI Trainer (Mathematics & Statistics)', Site.HIMALAYAS),
    ]);
    expect(out.canonical).toHaveLength(3);
    expect(new Set(out.assignments).size).toBe(3);
  });

  it('keeps one site\'s templated postings apart when the titles differ', async () => {
    const out = await service.dedup([
      job('1', 'Client Service Analyst - Livechat (Turkish required)', Site.WEWORKREMOTELY, TEMPLATE, 'Bybit'),
      job('2', 'Client Service Analyst - Livechat (Czech required)', Site.WEWORKREMOTELY, TEMPLATE, 'Bybit'),
    ]);
    expect(out.canonical).toHaveLength(2);
  });

  it('still merges a repost under the same title on one site', async () => {
    const out = await service.dedup([
      job('1', 'AI Trainer (Life Sciences)', Site.HIMALAYAS),
      job('2', 'AI Trainer (Life Sciences)', Site.HIMALAYAS),
    ]);
    expect(out.canonical).toHaveLength(1);
    expect(out.canonical[0].sources).toHaveLength(2);
  });

  it('still merges the same job across sites when the titles differ', async () => {
    const out = await service.dedup([
      job('1', 'Product Engineering Lead', Site.REMOTEOK, TEMPLATE, 'Tether'),
      job('2', 'Product Engineering Lead (QVAC) (100% remote)', Site.HIMALAYAS, TEMPLATE, 'Tether'),
    ]);
    expect(out.canonical).toHaveLength(1);
  });

  it('never lets a cross-site posting bridge two different postings from one site', async () => {
    const out = await service.dedup([
      job('1', 'AI Trainer (Life Sciences)', Site.HIMALAYAS),
      job('2', 'AI Trainer', Site.REMOTEOK),
      job('3', 'AI Trainer (Physical Sciences)', Site.HIMALAYAS),
    ]);
    const himalayas = [0, 2].map((i) => out.assignments[i]);
    expect(himalayas[0]).not.toEqual(himalayas[1]);
    // The remoteok posting joins exactly one of them.
    expect(himalayas).toContain(out.assignments[1]);
    expect(out.canonical).toHaveLength(2);
  });

  it('builds title keys that keep brackets and ignore punctuation and case', () => {
    expect(sameSiteTitleKey('AI Trainer (Life Sciences)')).toBe('ai trainer life sciences');
    expect(sameSiteTitleKey('Client Support &amp; Travel Booking')).toBe(sameSiteTitleKey('client support & travel booking'));
    expect(sameSiteTitleKey('Senior Engineer – Go')).toBe('senior engineer go');
    expect(sameSiteTitleKey('डेटा विश्लेषक')).toBe('डेटा विश्लेषक');
  });
});

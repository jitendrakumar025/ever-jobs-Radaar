import { DescriptionFormat, JobPostDto, JobType, LocationDto, ScraperInputDto } from '@ever-jobs/models';
import { StartupJobsService } from '../src/startupjobs.service';

/** Shape captured live from a startup.jobs detail page on 2026-11-06. */
const DETAIL_HTML = `<!doctype html><html><head>
<script type="application/ld+json">[{"@context":"http://schema.org","@type":"JobPosting",
"datePosted":"2026-11-05T14:58:43Z","validThrough":"2026-12-06T15:08:41Z",
"description":"<div class=\\"trix-content\\"><p>Help make investing feel more accessible.</p><ul><li>Own our community channels</li></ul><p>Contact jobs@ajbell.example</p></div>",
"employmentType":"FULL_TIME","title":"Social Media Community Executive",
"hiringOrganization":{"@type":"Organization","name":"AJ Bell","sameAs":null},
"jobLocation":{"@type":"Place","address":{"@type":"PostalAddress","addressCountry":"United Kingdom","addressRegion":"England","addressLocality":"London"}}},
{"@context":"http://schema.org","@type":"BreadcrumbList","itemListElement":[]}]
</script></head><body></body></html>`;

function feedJob(): JobPostDto {
  return new JobPostDto({
    id: 'startupjobs-10703542',
    title: 'Social Media Community Executive',
    companyName: 'AJ Bell',
    jobUrl: 'https://startup.jobs/social-media-community-executive-aj-bell-10703542',
    description: 'Help make investing feel more accessible.',
    datePosted: '2026-11-05',
    // Real feed labels leak the salary into the location string.
    location: new LocationDto({ city: 'London, United Kingdom · £45,000 – £55,000 per year' }),
  });
}

describe('StartupJobsService.applyDetail (Spec 5026)', () => {
  const service = new StartupJobsService();

  it('replaces the feed snippet with the full JSON-LD description and fills structured fields', () => {
    const job = feedJob();
    expect(service.applyDetail(job, DETAIL_HTML, DescriptionFormat.PLAIN)).toBe(true);

    expect(job.description).toContain('Help make investing feel more accessible.');
    expect(job.description).toContain('Own our community channels');
    expect(job.description).not.toContain('<p>');
    expect(job.emails).toEqual(['jobs@ajbell.example']);
    expect(job.employmentType).toBe('FULL_TIME');
    expect(job.jobType).toEqual([JobType.FULL_TIME]);
    expect(job.datePosted).toBe('2026-11-05T14:58:43Z');
    expect(job.location).toMatchObject({ city: 'London', state: 'England', country: 'United Kingdom' });
  });

  it('keeps HTML when no plain format is requested', () => {
    const job = feedJob();
    service.applyDetail(job, DETAIL_HTML, DescriptionFormat.HTML);
    expect(job.description).toContain('<p>Help make investing');
  });

  it('leaves the job untouched on a Cloudflare challenge page', () => {
    const job = feedJob();
    const before = { ...job };
    expect(service.applyDetail(job, '<html><title>Just a moment...</title></html>')).toBe(false);
    expect(job).toEqual(before);
  });
});

describe('StartupJobsService internship filter (Spec 5033)', () => {
  it('keeps intern-titled feed items only and tags them INTERNSHIP', async () => {
    const service = new StartupJobsService();
    const item = (title: string, n: number) => ({ title, link: `https://startup.jobs/x-${n}`, guid: `https://startup.jobs/x-${n}`, pubDate: 'Thu, 05 Nov 2026 10:00:00 +0000', description: 'Snippet\n\nBengaluru, India', categories: [] });
    jest.spyOn(service as any, 'fetchImpersonated').mockResolvedValue('<rss/>');
    jest.spyOn(service as any, 'parseFeed').mockReturnValue([
      item('Product Design Intern at Acme', 1),
      item('Backend Engineer at Interns Inc', 2),
      item('Internal Audit Lead at Acme', 3),
    ]);
    jest.spyOn(service as any, 'enrichFromDetailPages').mockResolvedValue(undefined);

    const res = await service.scrape(new ScraperInputDto({ jobType: JobType.INTERNSHIP, resultsWanted: 10 }));
    expect(res.jobs.map((j) => j.title)).toEqual(['Product Design Intern']);
    expect(res.jobs[0].jobType).toEqual([JobType.INTERNSHIP]);
  });
});

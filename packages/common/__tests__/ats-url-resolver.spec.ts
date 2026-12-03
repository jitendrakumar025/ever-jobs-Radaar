import {
  boardSlugGuesses,
  embeddedAtsJob,
  EmbeddedAtsUrlResolver,
  greenhouseApplyUrl,
  resolveAtsFromUrl,
} from '@ever-jobs/common';

describe('resolveAtsFromUrl (Spec 5032)', () => {
  it.each<[string, string, string]>([
    // The owner's links (2026-11-07)
    ['https://apply.workable.com/innovaccer-analytics/j/D0BC6865F3', 'workable', 'innovaccer-analytics'],
    ['https://www.careers-page.com/cloud-counselage-pvt-ltd/job/QXW77673', 'manatal', 'cloud-counselage-pvt-ltd'],
    ['https://athenainfonomics.keka.com/careers/applyjob/169211', 'keka', 'athenainfonomics'],
    ['https://grapecityindia.bamboohr.com/careers/63', 'bamboohr', 'grapecityindia'],
    ['https://visa.wd5.myworkdayjobs.com/visa_talent_portal/job/in---bengaluru-india/intern_ref083823w', 'workday', 'visa:5:visa_talent_portal'],
    // Other supported shapes
    ['https://boards.greenhouse.io/stripe/jobs/123', 'greenhouse', 'stripe'],
    ['https://job-boards.greenhouse.io/anthropic/jobs/456?gh_src=x', 'greenhouse', 'anthropic'],
    ['https://job-boards.eu.greenhouse.io/acme', 'greenhouse', 'acme'],
    ['https://jobs.lever.co/paytm/2a55d6c9-c564-443a-be3e-a3851db5a93b', 'lever', 'paytm'],
    ['https://jobs.eu.lever.co/acme/x', 'lever', 'acme'],
    ['https://jobs.ashbyhq.com/sarvam/8fb1615c', 'ashby', 'sarvam'],
    ['https://jobs.smartrecruiters.com/BoschGroup/744000160262689-backend', 'smartrecruiters', 'BoschGroup'],
    ['https://careers.smartrecruiters.com/Visa', 'smartrecruiters', 'Visa'],
    ['https://tether.recruitee.com/o/engineer', 'recruitee', 'tether'],
    ['https://zero-hash.breezy.hr/p/abc', 'breezyhr', 'zero-hash'],
    ['https://wevote.applytojob.com/apply/xyz', 'jazzhr', 'wevote'],
    ['https://kissflow.zohorecruit.in/jobs/Careers/121/x', 'zohorecruit', 'kissflow.zohorecruit.in'],
    ['https://acme.zohorecruit.com/jobs/Careers', 'zohorecruit', 'acme'],
    ['https://intel.wd1.myworkdayjobs.com/en-US/External/job/India-Bangalore/Eng_JR1', 'workday', 'intel:1:External'],
    ['https://accenture.wd103.myworkdayjobs.com/AccentureCareers', 'workday', 'accenture:103:AccentureCareers'],
    ['https://jobs.dover.com/peakflo/82748b96-3245-4c2e-b27a-b8c51a10797a', 'dover', 'peakflo'],
    ['https://app.dover.com/apply/kulfi/abc', 'dover', 'kulfi'],
    ['https://app.dover.com/jobs/needletailai', 'dover', 'needletailai'],
    ['https://hyatt.taleo.net/careersection/1/jobdetail.ftl?job=AUS011088', 'taleo', 'hyatt:1'],
    ['https://personio-gmbh.jobs.personio.de/job/1', 'personio', 'personio-gmbh'],
    ['https://ats.rippling.com/boom-supersonic/jobs/1', 'rippling', 'boom-supersonic'],
    ['https://jobs.jobvite.com/nutanix/job/o1', 'jobvite', 'nutanix'],
    ['https://join.com/companies/awork/123-role', 'join_com', 'awork'],
    ['https://careers-ccr.icims.com/jobs/1/x/job', 'icims', 'careers-ccr'],
    ['https://symetra.eightfold.ai/careers?pid=1', 'eightfold', 'symetra'],
  ])('%s → %s / %s', (url, site, companySlug) => {
    expect(resolveAtsFromUrl(url)).toEqual({ site, companySlug });
  });

  it.each([
    ['https://apply.workable.com/j/D0BC6865F3', /short link/],
    ['https://stripe.com/jobs/search?gh_jid=8172487', /custom domain/],
    ['https://jobs.dover.com/', /has no company/],
    ['https://www.example.com/careers', /no supported ATS/],
    ['not a url', /not a valid URL/],
    ['https://www.bamboohr.com/careers', /no supported ATS/],
  ])('%s is unsupported', (url, reason) => {
    const r = resolveAtsFromUrl(url) as { unsupported: string };
    expect(r.unsupported).toMatch(reason);
  });
});

describe('embedded ATS links (Spec 5037)', () => {
  it('builds the Greenhouse application page, which never redirects to the company site', () => {
    expect(greenhouseApplyUrl('stripe', 8172510)).toBe('https://job-boards.greenhouse.io/embed/job_app?for=stripe&token=8172510');
  });

  it.each<[string, unknown]>([
    ['https://stripe.com/jobs/search?gh_jid=8172510', { ats: 'greenhouse', jobId: '8172510', host: 'stripe.com' }],
    ['https://www.okta.com/company/careers/opportunity/8093704?gh_jid=8093704', { ats: 'greenhouse', jobId: '8093704', host: 'okta.com' }],
    ['https://acme.ai/careers?ashby_jid=C0406FE0-C8C0-44AA-AA3E-B879F2BF1049', { ats: 'ashby', jobId: 'c0406fe0-c8c0-44aa-aa3e-b879f2bf1049', host: 'acme.ai' }],
    ['https://job-boards.greenhouse.io/gitlab/jobs/8638232002?gh_jid=8638232002', null],
    ['https://jobs.lever.co/acme/123', null],
    ['https://acme.com/careers?gh_jid=abc', null],
    ['not a url', null],
  ])('%s → %j', (url, expected) => {
    expect(embeddedAtsJob(url)).toEqual(expected);
  });

  it.each<[string, string[]]>([
    ['careers.airbnb.com', ['airbnb', 'airbnbcom']],
    ['observe.ai', ['observe', 'observeai']],
    ['jobs.tata-elxsi.co.in', ['tata-elxsi', 'tataelxsi', 'tata-elxsicoin']],
    ['localhost', []],
  ])('guesses board slugs for %s', (host, expected) => {
    expect(boardSlugGuesses(host)).toEqual(expected);
  });

  it('accepts a Greenhouse board only when its API lists that job, and asks once per host', async () => {
    const probe = jest.fn(async (url: string) =>
      url === 'https://boards-api.greenhouse.io/v1/boards/observeai/jobs/111'
        ? { status: 200, data: { id: 111 } }
        : { status: 404, data: null });
    const resolver = new EmbeddedAtsUrlResolver(probe);
    await expect(resolver.resolve('https://www.observe.ai/position?gh_jid=111'))
      .resolves.toBe('https://job-boards.greenhouse.io/embed/job_app?for=observeai&token=111');
    await expect(resolver.resolve('https://www.observe.ai/position?gh_jid=222'))
      .resolves.toBe('https://job-boards.greenhouse.io/embed/job_app?for=observeai&token=222');
    expect(probe).toHaveBeenCalledTimes(2); // "observe" missed, "observeai" hit; the second job reuses it
  });

  it('leaves a link alone when no guess is confirmed or the ATS cannot be reached', async () => {
    const miss = new EmbeddedAtsUrlResolver(async () => ({ status: 404, data: null }));
    await expect(miss.resolve('https://acme.com/careers?gh_jid=123')).resolves.toBe('https://acme.com/careers?gh_jid=123');
    const down = new EmbeddedAtsUrlResolver(async () => { throw new Error('ECONNRESET'); });
    await expect(down.resolve('https://acme.com/careers?gh_jid=123')).resolves.toBe('https://acme.com/careers?gh_jid=123');
    await expect(down.resolve('https://www.naukri.com/job-listings-123')).resolves.toBe('https://www.naukri.com/job-listings-123');
  });

  it('maps an Ashby embed to jobs.ashbyhq.com only for a job on that org board', async () => {
    const id = 'c0406fe0-c8c0-44aa-aa3e-b879f2bf1049';
    const resolver = new EmbeddedAtsUrlResolver(async (url: string) =>
      url.endsWith('/job-board/sarvam') ? { status: 200, data: { jobs: [{ id }] } } : { status: 404, data: null });
    await expect(resolver.resolve(`https://www.sarvam.ai/careers?ashby_jid=${id}`)).resolves.toBe(`https://jobs.ashbyhq.com/sarvam/${id}`);
    const other = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    await expect(resolver.resolve(`https://www.sarvam.ai/careers?ashby_jid=${other}`)).resolves.toBe(`https://www.sarvam.ai/careers?ashby_jid=${other}`);
  });
});

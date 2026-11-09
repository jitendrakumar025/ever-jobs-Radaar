import 'reflect-metadata';

const mockAtsCheck = jest.fn();
jest.mock('@ever-jobs/common', () => {
  const actual = jest.requireActual('@ever-jobs/common');
  return { ...actual, checkAtsJobResource: (...args: unknown[]) => mockAtsCheck(...args) };
});

import { GreenhouseService } from '@ever-jobs/source-ats-greenhouse';
import { LeverService } from '@ever-jobs/source-ats-lever';
import { AshbyService } from '@ever-jobs/source-ats-ashby';
import { SmartRecruitersService } from '@ever-jobs/source-ats-smartrecruiters';
import { LivenessController } from '../liveness.controller';

const verdict = (result: string, code: string) => ({ url: 'u', result, code, checkedAt: 'now' });

describe('source checkLiveness implementations (Spec 5028)', () => {
  beforeEach(() => mockAtsCheck.mockReset().mockResolvedValue(verdict('active', 'ats_listed')));

  it('Greenhouse → boards job-by-id', async () => {
    await new GreenhouseService().checkLiveness({ url: 'https://stripe.com/jobs/search?gh_jid=8172487', sourceJobId: 'gh-8172487', companySlug: 'stripe' });
    expect(mockAtsCheck).toHaveBeenCalledWith('https://api.greenhouse.io/v1/boards/stripe/jobs/8172487', 'https://stripe.com/jobs/search?gh_jid=8172487');
  });

  it('Lever → postings/{site}/{uuid}, EU host for EU tenants', async () => {
    const id = '2a55d6c9-c564-443a-be3e-a3851db5a93b';
    await new LeverService().checkLiveness({ url: `https://jobs.lever.co/spotify/${id}`, sourceJobId: `lever-${id}`, companySlug: 'spotify' });
    expect(mockAtsCheck.mock.calls[0][0]).toBe(`https://api.lever.co/v0/postings/spotify/${id}`);
    await new LeverService().checkLiveness({ url: `https://jobs.eu.lever.co/acme/${id}`, sourceJobId: `lever-${id}`, companySlug: 'acme' });
    expect(mockAtsCheck.mock.calls[1][0]).toBe(`https://api.eu.lever.co/v0/postings/acme/${id}`);
  });

  it('Ashby → jobs.ashbyhq.com/{org}/{uuid}', async () => {
    const id = '8fb1615c-34bf-47c4-a1d1-b7b2f836bbd3';
    await new AshbyService().checkLiveness({ url: `https://jobs.ashbyhq.com/openai/${id}`, sourceJobId: `ashby-${id}`, companySlug: 'openai' });
    expect(mockAtsCheck.mock.calls[0][0]).toBe(`https://jobs.ashbyhq.com/openai/${id}`);
  });

  it('SmartRecruiters → companies/{c}/postings/{id}', async () => {
    await new SmartRecruitersService().checkLiveness({ url: 'https://jobs.smartrecruiters.com/BoschGroup/744', sourceJobId: 'sr-744', companySlug: 'BoschGroup' });
    expect(mockAtsCheck.mock.calls[0][0]).toBe('https://api.smartrecruiters.com/v1/companies/BoschGroup/postings/744');
  });

  it('returns null (caller falls back) without a tenant slug or with a foreign id', async () => {
    expect(await new GreenhouseService().checkLiveness({ url: 'x', sourceJobId: 'gh-1' })).toBeNull();
    expect(await new GreenhouseService().checkLiveness({ url: 'x', sourceJobId: 'lever-1', companySlug: 'stripe' })).toBeNull();
    expect(await new LeverService().checkLiveness({ url: 'x', sourceJobId: 'lever-not-a-uuid', companySlug: 's' })).toBeNull();
    expect(mockAtsCheck).not.toHaveBeenCalled();
  });
});

describe('LivenessController (Spec 5028)', () => {
  const sourceCheck = jest.fn();
  const httpCheck = jest.fn();
  const registry: any = {
    getScraper: (site: string) => (site === 'greenhouse' ? { checkLiveness: sourceCheck } : site === 'naukri' ? {} : undefined),
  };

  beforeEach(() => {
    sourceCheck.mockReset();
    httpCheck.mockReset().mockResolvedValue(verdict('active', 'apply_control_visible'));
  });

  it('uses the source check when available, generic HTTP otherwise, preserving order', async () => {
    sourceCheck.mockResolvedValue(verdict('expired', 'ats_not_found'));
    const ctrl = new LivenessController(registry, { check: httpCheck, checkBatch: jest.fn() });
    const { results } = await ctrl.check({ jobs: [
      { url: 'https://a', site: 'greenhouse', sourceJobId: 'gh-1', companySlug: 'stripe' },
      { url: 'https://b', site: 'naukri' },
      { url: 'https://c' },
    ] });
    expect(results.map(r => [r.method, r.code])).toEqual([
      ['source', 'ats_not_found'],
      ['http', 'apply_control_visible'],
      ['http', 'apply_control_visible'],
    ]);
    expect(httpCheck).toHaveBeenCalledTimes(2);
  });

  it('falls back to HTTP when the source check returns null or throws', async () => {
    sourceCheck.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('boom'));
    const ctrl = new LivenessController(registry, { check: httpCheck, checkBatch: jest.fn() });
    const { results } = await ctrl.check({ jobs: [{ url: 'https://a', site: 'greenhouse' }, { url: 'https://b', site: 'greenhouse' }] });
    expect(results.every(r => r.method === 'http')).toBe(true);
  });

  it('without any checker every verdict is uncertain (never expired)', async () => {
    const ctrl = new LivenessController({ getScraper: () => undefined } as any, undefined);
    const { results } = await ctrl.check({ jobs: [{ url: 'https://a' }] });
    expect(results[0]).toMatchObject({ result: 'uncertain', method: 'none' });
  });
});

const mockGet = jest.fn();
jest.mock('../src/http', () => ({ createHttpClient: () => ({ get: mockGet }) }));

import { checkAtsJobResource, stripJobIdPrefix } from '../src/utils/ats-liveness';

describe('checkAtsJobResource (Spec 5028)', () => {
  beforeEach(() => mockGet.mockReset());

  it.each<[number, string, string]>([
    [200, 'active', 'ats_listed'],
    [404, 'expired', 'ats_not_found'],
    [410, 'expired', 'ats_not_found'],
    [403, 'uncertain', 'access_blocked'],
    [429, 'uncertain', 'access_blocked'],
    [500, 'uncertain', 'http_error'],
  ])('HTTP %i → %s / %s', async (status, result, code) => {
    mockGet.mockResolvedValue({ status });
    const v = await checkAtsJobResource('https://api.example/jobs/1', 'https://jobs.example/1');
    expect(v).toMatchObject({ url: 'https://jobs.example/1', result, code, httpStatus: status });
  });

  it('a transport failure is uncertain, never expired, and never throws', async () => {
    mockGet.mockRejectedValue(new Error('ECONNRESET'));
    const v = await checkAtsJobResource('https://api.example/jobs/1', 'https://jobs.example/1');
    expect(v).toMatchObject({ result: 'uncertain', code: 'fetch_failed' });
  });

  it('stripJobIdPrefix', () => {
    expect(stripJobIdPrefix('gh-8172487', 'gh-')).toBe('8172487');
    expect(stripJobIdPrefix('lever-abc', 'gh-')).toBeNull();
    expect(stripJobIdPrefix(null, 'gh-')).toBeNull();
    expect(stripJobIdPrefix('gh-', 'gh-')).toBeNull();
  });
});

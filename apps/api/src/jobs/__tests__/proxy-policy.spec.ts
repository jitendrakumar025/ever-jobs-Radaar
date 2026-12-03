import { resolveProxies } from '../proxy-policy';

describe('resolveProxies (Spec 5036)', () => {
  const pool = ['http://user:pass@proxy.example:8000'];

  it("uses the caller's own proxies over the default pool", () => {
    expect(resolveProxies('indeed', ['socks5://own:1080'], pool, ['linkedin'])).toEqual(['socks5://own:1080']);
  });

  it('applies the pool to every site when no sites are named (previous behaviour)', () => {
    expect(resolveProxies('greenhouse', undefined, pool, [])).toEqual(pool);
    expect(resolveProxies('linkedin', [], pool, [])).toEqual(pool);
  });

  it('applies the pool only to the named sites, case-insensitively', () => {
    expect(resolveProxies('linkedin', undefined, pool, ['LinkedIn', 'naukri'])).toEqual(pool);
    expect(resolveProxies('naukri', undefined, pool, ['LinkedIn', 'naukri'])).toEqual(pool);
    expect(resolveProxies('greenhouse', undefined, pool, ['linkedin', 'naukri'])).toBeUndefined();
  });

  it('returns no proxies when no pool is configured', () => {
    expect(resolveProxies('linkedin', undefined, [], ['linkedin'])).toBeUndefined();
  });
});

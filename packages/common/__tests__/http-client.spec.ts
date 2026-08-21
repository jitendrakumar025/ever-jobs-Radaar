import axios from 'axios';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { HttpClient } from '../src/http/http-client';

jest.mock('axios');
jest.mock('https-proxy-agent', () => ({
  HttpsProxyAgent: jest.fn().mockImplementation((proxyUrl: string) => ({
    kind: 'https',
    proxyUrl,
  })),
}));
jest.mock('socks-proxy-agent', () => ({
  SocksProxyAgent: jest.fn().mockImplementation((proxyUrl: string) => ({
    kind: 'socks',
    proxyUrl,
  })),
}));

describe('HttpClient', () => {
  const request = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    (axios.create as jest.Mock).mockReturnValue({
      request,
      defaults: { headers: { common: {} } },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('retries transient proxy network failures with the next proxy', async () => {
    request
      .mockRejectedValueOnce(Object.assign(new Error('connect timeout'), { code: 'ETIMEDOUT' }))
      .mockResolvedValueOnce({ data: 'ok', status: 200 });

    const client = new HttpClient({
      proxies: ['bad-user:bad-pass@31.59.20.176:6754', 'good-user:good-pass@31.56.127.193:7684'],
      retries: 1,
      retryDelay: 0,
    });

    const response = await client.get('https://www.linkedin.com/jobs-guest/jobs/api/search');

    expect(response.data).toBe('ok');
    expect(request).toHaveBeenCalledTimes(2);
    expect(HttpsProxyAgent).toHaveBeenNthCalledWith(1, 'http://bad-user:bad-pass@31.59.20.176:6754');
    expect(HttpsProxyAgent).toHaveBeenNthCalledWith(2, 'http://good-user:good-pass@31.56.127.193:7684');
  });

  it('retries LinkedIn-style 999 responses with a rotated proxy', async () => {
    request
      .mockRejectedValueOnce(Object.assign(new Error('blocked'), { response: { status: 999 } }))
      .mockResolvedValueOnce({ data: '<html></html>', status: 200 });

    const client = new HttpClient({
      proxies: ['proxy-a:1000', 'socks5://proxy-b:2000'],
      retries: 1,
      retryDelay: 0,
    });

    await client.get('https://www.linkedin.com/jobs/view/123');

    expect(request).toHaveBeenCalledTimes(2);
    expect(HttpsProxyAgent).toHaveBeenCalledWith('http://proxy-a:1000');
    expect(SocksProxyAgent).toHaveBeenCalledWith('socks5://proxy-b:2000');
  });
});

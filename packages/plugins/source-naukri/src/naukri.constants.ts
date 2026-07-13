// Nkparam deliberately excluded — it's a signed, timestamp-bound token that
// must be generated fresh per request (see naukri.crypto.ts's
// generateNkparam()), not a static header. A hardcoded value here always
// eventually 406s ("recaptcha required") once stale.
export const NAUKRI_HEADERS: Record<string, string> = {
  authority: 'www.naukri.com',
  accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
  'cache-control': 'max-age=0',
  'upgrade-insecure-requests': '1',
  appid: '109',
  systemid: 'Naukri',
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
};

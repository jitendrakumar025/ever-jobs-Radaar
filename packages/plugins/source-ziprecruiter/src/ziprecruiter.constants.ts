// Ground-truthed against the current python-jobspy reference implementation
// (jobspy/ziprecruiter/constant.py) — our headers/auth key/session-init body
// had drifted from it (stale/incorrect port): User-Agent claimed a desktop
// Mac browser while hitting the iOS-app-only /jobs-app/* API, the auth key
// didn't match, several headers (x-pushnotificationid, x-deviceid, accept)
// were missing entirely, and the session-init POST was sent as JSON instead
// of the repeated-key form-urlencoded body the endpoint expects. Confirmed
// live: with the old headers, api.ziprecruiter.com returns
// {"error_code":"forbidden cf-waf"}; with these corrected ones the WAF
// rejection clears (error code changes to a different, IP-reputation-style
// block — see ziprecruiter.service.ts).
export const ZIPRECRUITER_HEADERS: Record<string, string> = {
  Host: 'api.ziprecruiter.com',
  accept: '*/*',
  'x-zr-zva-override': '100000000;vid:ZT1huzm_EQlDTVEc',
  'x-pushnotificationid': '0ff4983d38d7fc5b3370297f2bcffcf4b3321c418f5c22dd152a0264707602a0',
  'x-deviceid': 'D77B3A92-E589-46A4-8A39-6EF6F1D86006',
  'user-agent': 'Job Search/87.0 (iPhone; CPU iOS 16_6_1 like Mac OS X)',
  authorization: 'Basic YTBlZjMyZDYtN2I0Yy00MWVkLWEyODMtYTI1NDAzMzI0YTcyOg==',
  'accept-language': 'en-US,en;q=0.9',
};

/**
 * `/jobs-app/event` (session init) expects `application/x-www-form-urlencoded`
 * with a REPEATED `property` key (one pair per device-telemetry field) — not
 * a JSON object. `URLSearchParams.append()` preserves repeated keys exactly
 * like Python's `requests` does for a list-of-tuples body, which is what the
 * reference implementation sends.
 */
export function buildZipRecruiterSessionBody(): URLSearchParams {
  const body = new URLSearchParams();
  body.append('event_type', 'session');
  body.append('logged_in', 'false');
  body.append('number_of_retry', '1');
  body.append('property', 'model:iPhone');
  body.append('property', 'os:iOS');
  body.append('property', 'locale:en_us');
  body.append('property', 'app_build_number:4734');
  body.append('property', 'app_version:91.0');
  body.append('property', 'manufacturer:Apple');
  body.append('property', `timestamp:${new Date().toISOString()}`);
  body.append('property', 'screen_height:852');
  body.append('property', 'os_version:16.6.1');
  body.append('property', 'source:install');
  body.append('property', 'screen_width:393');
  body.append('property', 'device_model:iPhone 14 Pro');
  body.append('property', 'brand:Apple');
  return body;
}

import type { LivenessVerdict } from '@ever-jobs/models';
import { createHttpClient } from '../http';

/**
 * Spec 5028: definitive job-by-id liveness for ATS APIs.
 *
 * GET the URL of a single job resource:
 * - 2xx → `active / ats_listed`
 * - 404 / 410 → `expired / ats_not_found`
 * - anything else (403, 429, 5xx, timeout) → `uncertain`, never expired.
 *
 * Verified live 2026-11-06: Greenhouse (`boards-api …/jobs/{id}`), Lever
 * (`api.lever.co/v0/postings/{site}/{id}`), SmartRecruiters
 * (`/v1/companies/{c}/postings/{id}`) and Ashby (`jobs.ashbyhq.com/{org}/{id}`)
 * each return 200 for an open job and 404 for an unknown id. Never throws.
 */
export async function checkAtsJobResource(
  resourceUrl: string,
  verdictUrl: string,
  options: { timeoutSeconds?: number; accept?: string } = {},
): Promise<LivenessVerdict> {
  const checkedAt = new Date().toISOString();
  const client = createHttpClient({ timeout: options.timeoutSeconds ?? 20 });
  try {
    const res = await client.get(resourceUrl, {
      headers: { Accept: options.accept ?? 'application/json' },
      maxRedirects: 3,
      validateStatus: () => true,
    });
    const status = res.status;
    if (status >= 200 && status < 300) return { url: verdictUrl, result: 'active', code: 'ats_listed', httpStatus: status, checkedAt };
    if (status === 404 || status === 410) return { url: verdictUrl, result: 'expired', code: 'ats_not_found', httpStatus: status, checkedAt };
    if (status === 403 || status === 429) return { url: verdictUrl, result: 'uncertain', code: 'access_blocked', httpStatus: status, checkedAt };
    return { url: verdictUrl, result: 'uncertain', code: 'http_error', httpStatus: status, checkedAt };
  } catch {
    return { url: verdictUrl, result: 'uncertain', code: 'fetch_failed', checkedAt };
  }
}

/** Strip a plugin id prefix ("gh-8172487" → "8172487"); returns null when the prefix is absent. */
export function stripJobIdPrefix(sourceJobId: string | null | undefined, prefix: string): string | null {
  if (!sourceJobId || !sourceJobId.startsWith(prefix)) return null;
  const id = sourceJobId.slice(prefix.length).trim();
  return id || null;
}

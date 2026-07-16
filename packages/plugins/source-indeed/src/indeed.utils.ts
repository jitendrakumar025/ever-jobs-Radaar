import { JobType, CompensationInterval, getCompensationInterval, getJobTypeFromString } from '@ever-jobs/models';

/**
 * Get job types from Indeed attribute list. Attribute `key`s are opaque
 * short codes (e.g. "CF3CP") with no discoverable prefix — the old
 * `key?.startsWith('job-types')` filter never matched anything real.
 * Every attribute's `label` needs to be tried against the known job-type
 * aliases instead (matches the reference implementation).
 */
export function getJobType(attributes: { label: string; key: string }[]): JobType[] | null {
  if (!attributes) return null;
  const types: JobType[] = [];
  for (const attr of attributes) {
    const jt = getJobTypeFromString(attr.label);
    if (jt && !types.includes(jt)) types.push(jt);
  }
  return types.length > 0 ? types : null;
}

/**
 * Extract compensation from Indeed API data.
 */
export function getCompensation(compensation: any): {
  interval: CompensationInterval | null;
  minAmount: number | null;
  maxAmount: number | null;
  currency: string | null;
} | null {
  if (!compensation) return null;
  if (!compensation.baseSalary && !compensation.estimated) return null;

  const baseSalary = compensation.baseSalary ?? compensation.estimated?.baseSalary;
  if (!baseSalary?.range) return null;

  const interval = baseSalary.unitOfWork ? getCompensationInterval(baseSalary.unitOfWork) : null;
  const currency = compensation.estimated ? compensation.estimated.currencyCode : (compensation.currencyCode ?? 'USD');

  return {
    interval,
    minAmount: baseSalary.range.min ?? null,
    maxAmount: baseSalary.range.max ?? null,
    currency,
  };
}

/**
 * Determine if an Indeed job is remote — attributes alone (the old check)
 * miss most remote postings. Matches the reference: any of attribute
 * labels, the description text, or the formatted location string
 * mentioning "remote" / "work from home" / "wfh".
 */
export function isJobRemote(
  attributes: { label: string; key: string }[],
  description: string | null,
  locationFormattedLong: string | null,
): boolean {
  const keywords = ['remote', 'work from home', 'wfh'];
  const matches = (text: string | null | undefined) =>
    !!text && keywords.some((kw) => text.toLowerCase().includes(kw));

  return (
    (attributes ?? []).some((attr) => matches(attr.label)) ||
    matches(description) ||
    matches(locationFormattedLong)
  );
}

/** Cleans up Indeed's raw industry label (e.g. "Iv1_Something_Else" -> "Something Else"). */
export function formatIndustry(industry: string | null | undefined): string | null {
  if (!industry) return null;
  return industry.replace(/^Iv1_?/, '').replace(/_/g, ' ').trim() || null;
}
import { CompensationDto, LocationDto, getCompensationInterval } from '@ever-jobs/models';

/** Parse compensation from a Glassdoor job header's payPeriodAdjustedPay band. */
export function parseCompensation(header: any): CompensationDto | null {
  const pay = header.payPeriodAdjustedPay;
  if (!pay || (pay.p10 == null && pay.p50 == null && pay.p90 == null)) return null;

  const interval = header.payPeriod ? getCompensationInterval(header.payPeriod) : null;

  return new CompensationDto({
    minAmount: pay.p10 != null ? Math.floor(pay.p10) : null,
    maxAmount: pay.p90 != null ? Math.floor(pay.p90) : (pay.p10 != null ? Math.floor(pay.p10) : null),
    currency: header.payCurrency ?? 'USD',
    interval: interval ?? undefined,
  });
}

/** Parse location from a Glassdoor job header's locationName ("City, State"). */
export function parseLocation(locationName: string | null): LocationDto | null {
  if (!locationName || locationName === 'Remote') return null;
  const [city, state] = locationName.split(', ');
  return new LocationDto({ city: city || null, state: state || null });
}

/** Get the pagination cursor for a specific page number from Glassdoor's paginationCursors array. */
export function getCursorForPage(
  paginationCursors: { cursor: string; pageNumber: number }[],
  pageNumber: number,
): string | null {
  return paginationCursors.find((c) => c.pageNumber === pageNumber)?.cursor ?? null;
}
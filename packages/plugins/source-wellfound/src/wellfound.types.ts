/**
 * Shapes read from Wellfound's public location pages (`/location/{slug}`), which embed their
 * Apollo cache in `__NEXT_DATA__` (verified live 2026-11-19, Spec 5037). Untrusted external
 * payloads: every field is optional.
 */

export interface WellfoundRef {
  __ref?: string;
}

/** `JobListingSearchResult:{id}` in the Apollo cache. */
export interface WellfoundListing {
  __typename?: 'JobListingSearchResult';
  id?: string | number | null;
  title?: string | null;
  slug?: string | null;
  /** Markdown. */
  description?: string | null;
  /** "full-time", "contract", "internship", "cofounder", … */
  jobType?: string | null;
  locationNames?: string[] | null;
  remote?: boolean | null;
  acceptedRemoteLocationNames?: string[] | null;
  /** "$82k – $115k • 0.5% – 2.0%" */
  compensation?: string | null;
  /** Unix seconds. */
  liveStartAt?: number | null;
  primaryRoleTitle?: string | null;
  /** "AtsIntegration::Greenhouse::Listing" when imported from an ATS. */
  atsSource?: string | null;
}

/** `StartupResult:{id}`: a company and the job listings the page shows for it. */
export interface WellfoundStartup {
  __typename?: 'StartupResult';
  id?: string | null;
  name?: string | null;
  slug?: string | null;
  highConcept?: string | null;
  companySize?: string | null;
  logoUrl?: string | null;
  highlightedJobListings?: WellfoundRef[] | null;
}

/** `ROOT_QUERY["seoLandingPageJobSearchResults(...)"]`. */
export interface WellfoundSearchResults {
  totalJobCount?: number | null;
  totalStartupCount?: number | null;
  perPage?: number | null;
  pageCount?: number | null;
}

export type WellfoundApolloState = Record<string, { __typename?: string; [key: string]: unknown }>;

/** One page, parsed: each listing with its company, plus the page count the site reports. */
export interface WellfoundPage {
  jobs: Array<{ listing: WellfoundListing; startup: WellfoundStartup }>;
  pageCount: number | null;
  totalJobCount: number | null;
}

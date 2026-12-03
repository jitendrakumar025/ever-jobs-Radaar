/**
 * Shapes of the two YC data sources this plugin reads. Only fields the
 * plugin actually uses are typed; both are untrusted external payloads so
 * every field is optional.
 */

/** A job entry from GET /jobs/search?q= or the GET /jobs SSR `data-page` blob. */
export interface YcListJob {
  id?: number | null;
  title?: string | null;
  jobType?: string | null;
  location?: string | null;
  roleType?: string | null;
  salary?: string | null;
  companyName?: string | null;
  companySlug?: string | null;
  companyBatch?: string | null;
  companyOneLiner?: string | null;
  companyLogoUrl?: string | null;
  companyLastActiveAt?: string | null;
  applyUrl?: string | null;
}

/** GET /jobs/search?q= response shape. */
export interface YcSearchResponse {
  jobs?: YcListJob[] | null;
}

/** `props.job` on the GET /jobs/{id} detail page (component `JobDetailPage`). */
export interface YcDetailJob {
  id?: number | null;
  title?: string | null;
  salaryRange?: string | null;
  equityRange?: string | null;
  location?: string | null;
  jobType?: string | null;
  sponsorsVisa?: string | null;
  minExperience?: string | null;
  skills?: string[] | null;
  descriptionHtml?: string | null;
  interviewProcessHtml?: string | null;
}

/** `props.company` on the GET /jobs/{id} detail page. */
export interface YcDetailCompany {
  name?: string | null;
  slug?: string | null;
  batch?: string | null;
  description?: string | null;
  hiringDescriptionHtml?: string | null;
  website?: string | null;
  location?: string | null;
  country?: string | null;
}

/** `props` of the GET /jobs SSR page (component `jobs/public/pages/JobsPage`). */
export interface YcListPageProps {
  jobs?: YcListJob[] | null;
}

/** One posting on a ycombinator.com location or role page (component `WaasJobListingsPage`). */
export interface YcLocationPosting {
  id?: number | null;
  title?: string | null;
  location?: string | null;
  type?: string | null;
  salaryRange?: string | null;
  companyName?: string | null;
  /** "/companies/{slug}" */
  companyUrl?: string | null;
  companyBatchName?: string | null;
  companyOneLiner?: string | null;
  companyLogoUrl?: string | null;
}

/** `props` of a ycombinator.com /jobs/location/{slug} or /jobs/role/{role}/{slug} page. */
export interface YcLocationPageProps {
  jobPostings?: YcLocationPosting[] | null;
  /** [label, path] pairs, e.g. ["Software Engineer", "/jobs/role/software-engineer/india"]. */
  sidebarLinks?: Array<[string, string]> | null;
}

/** `props` of the GET /jobs/{id} detail page. */
export interface YcDetailPageProps {
  job?: YcDetailJob | null;
  company?: YcDetailCompany | null;
  applyUrl?: string | null;
}

/** The decoded Inertia `data-page` payload, generic over its `props` shape. */
export interface YcInertiaPage<TProps> {
  component?: string | null;
  props?: TProps | null;
}
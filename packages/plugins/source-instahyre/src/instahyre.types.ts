/**
 * Shapes of the two Instahyre data sources this plugin reads. Only fields
 * the plugin actually uses are typed; both are untrusted external payloads
 * so every field is optional.
 */

/** One entry in `GET /api/v1/job_search`'s `objects` array. */
export interface InstahyreListJob {
  id?: number | null;
  title?: string | null;
  candidate_title?: string | null;
  public_url?: string | null;
  locations?: string | null;
  keywords?: string[] | null;
  accept_outstation?: boolean | null;
  employer?: InstahyreListEmployer | null;
}

export interface InstahyreListEmployer {
  company_name?: string | null;
  company_tagline?: string | null;
  instahyre_note?: string | null;
  employee_count?: number | null;
  company_founded?: number | null;
  profile_image_src?: string | null;
}

export interface InstahyreListResponse {
  objects?: InstahyreListJob[] | null;
  meta?: {
    total_count?: number | null;
    next?: string | null;
  } | null;
}

/** The schema.org `JobPosting` JSON-LD block on a job's public detail page. */
export interface InstahyreJobPosting {
  title?: string | null;
  description?: string | null;
  employmentType?: string | null;
  datePosted?: string | null;
  jobLocation?: Array<{
    address?: {
      addressLocality?: string | null;
      addressRegion?: string | null;
      addressCountry?: string | null;
    } | null;
  }> | null;
  hiringOrganization?: {
    name?: string | null;
    sameAs?: string | null;
    logo?: string | null;
  } | null;
  baseSalary?: {
    currency?: string | null;
    value?: {
      value?: number | null;
      minValue?: number | null;
      maxValue?: number | null;
    } | null;
  } | null;
}
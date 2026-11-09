/** Shapes of the jobs.dover.com job-board API (Spec 5030). */

export interface DoverJobsLocationOption {
  id?: string;
  display_name?: string | null;
  location_type?: 'CITY' | 'COUNTRY' | string | null;
  city?: string | null;
  state?: string | null;
  /** ISO-2, e.g. "IN". */
  country?: string | null;
}

export interface DoverJobsLocation {
  location_type?: 'REMOTE' | 'IN_OFFICE' | 'HYBRID' | string | null;
  location_option?: DoverJobsLocationOption | null;
  name?: string | null;
  is_primary?: boolean | null;
}

export interface DoverJobsCompensation {
  lower_bound?: number | null;
  upper_bound?: number | null;
  currency_code?: string | null;
  /** "YEARLY" | "HOURLY" | "MONTHLY" | … */
  salary_range_type?: string | null;
  employment_type?: string | null;
}

export interface DoverJobsClient {
  id?: string;
  name?: string | null;
  logo?: string | null;
  slug?: string | null;
}

export interface DoverJobsListItem {
  id: string;
  title?: string | null;
  locations?: DoverJobsLocation[] | null;
  workplace_type?: 'REMOTE' | 'ONSITE' | 'HYBRID' | string | null;
  employment_type?: 'FULL_TIME' | 'PART_TIME' | 'CONTRACT' | 'INTERNSHIP' | string | null;
  compensation?: DoverJobsCompensation | null;
  client?: DoverJobsClient | null;
  date_posted?: string | null;
}

export interface DoverJobsDetail extends DoverJobsListItem {
  user_provided_description?: string | null;
}

export interface DoverJobsListResponse {
  count?: number;
  next?: string | null;
  results?: DoverJobsListItem[];
}

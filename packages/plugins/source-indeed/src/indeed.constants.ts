// Ported from a working reference scraper (same one that fixed Glassdoor) —
// three concrete bugs here, not a real Cloudflare block as previously
// assumed: (1) the api-key below was corrupted/mistyped past its shared
// prefix vs the reference's key, (2) `indeed-app-info` was missing
// entirely — without it, the mobile-app api-key is presented with no
// matching identity signal, (3) the User-Agent claimed desktop Safari
// instead of the iOS Indeed App the key is reverse-engineered from.
export const INDEED_HEADERS: Record<string, string> = {
  Host: 'apis.indeed.com',
  'content-type': 'application/json',
  'indeed-api-key': '161092c2017b5bbab13edb12461a62d5a833871e7cad6d9d475304573de67ac8',
  accept: 'application/json',
  'indeed-locale': 'en-US',
  'accept-language': 'en-US,en;q=0.9',
  'user-agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Indeed App 193.1',
  'indeed-app-info': 'appv=193.1; appid=com.indeed.jobsearch; osv=16.6.1; os=ios; dtype=phone',
};

// The old query used a made-up schema (`employer.companyProfile.*`,
// `location.state`/`country`, a top-level `fromage`/`dateOnSiteFrom`
// argument) that GraphQL validation rejects outright — confirmed live via
// direct testing against the real schema. The reference scraper builds
// `what`/`location`/`cursor`/`filters` as literal inlined GraphQL text
// (not `$`-variables bound to an input type we can't see the name of) and
// gets real data back; ported that approach verbatim rather than guessing
// at variable input-type names.
const INDEED_JOB_FIELDS = `
    pageInfo {
      nextCursor
    }
    results {
      trackingKey
      job {
        source { name }
        key
        title
        datePublished
        dateOnIndeed
        description { html }
        location {
          countryName
          countryCode
          admin1Code
          city
          postalCode
          streetAddress
          formatted { short long }
        }
        compensation {
          estimated {
            currencyCode
            baseSalary { unitOfWork range { ... on Range { min max } } }
          }
          baseSalary { unitOfWork range { ... on Range { min max } } }
          currencyCode
        }
        attributes { key label }
        employer {
          relativeCompanyPageUrl
          name
          dossier {
            employerDetails {
              addresses
              industry
              employeesLocalizedLabel
              revenueLocalizedLabel
              briefDescription
              ceoName
              ceoPhotoUrl
            }
            images { headerImageUrl squareLogoUrl }
            links { corporateWebsite }
          }
        }
        recruit { viewJobUrl detailedSalary workSchedule }
      }
    }`;

export interface IndeedFilterParams {
  hoursOld?: number;
  easyApply?: boolean;
  jobTypeKey?: string;
  isRemote?: boolean;
}

const JOB_TYPE_ATTRIBUTE_KEY: Record<string, string> = {
  fulltime: 'CF3CP',
  parttime: '75GKK',
  contract: 'NJXCK',
  internship: 'VDTG7',
};

export function getJobTypeAttributeKey(jobType: string): string | undefined {
  return JOB_TYPE_ATTRIBUTE_KEY[jobType];
}

/**
 * Builds the `filters:` argument fragment. Indeed's filter shapes are
 * mutually exclusive/priority-ordered in the reference implementation —
 * an hours-old filter takes priority over easy-apply, which takes
 * priority over job-type/remote — not merged into one combined filter.
 */
export function buildFiltersFragment(params: IndeedFilterParams): string {
  if (params.hoursOld) {
    return `filters: { date: { field: "dateOnIndeed", start: "${params.hoursOld}h" } }`;
  }
  if (params.easyApply) {
    return `filters: { keyword: { field: "indeedApplyScope", keys: ["DESKTOP"] } }`;
  }
  const keys: string[] = [];
  if (params.jobTypeKey) keys.push(params.jobTypeKey);
  if (params.isRemote) keys.push('DSQF7');
  if (keys.length === 0) return '';
  const keysStr = keys.map((k) => `"${k}"`).join(', ');
  return `filters: { composite: { filters: [{ keyword: { field: "attributes", keys: [${keysStr}] } }] } }`;
}

/** Builds the full GetJobData query with literal (non-variable) search params inlined, matching what the API actually validates. */
export function buildIndeedSearchQuery(params: {
  what?: string;
  location?: string;
  distance?: number;
  cursor?: string | null;
  filters: string;
}): string {
  const what = params.what ? `what: "${params.what.replace(/"/g, '\\"')}"` : '';
  const location = params.location
    ? `location: { where: "${params.location.replace(/"/g, '\\"')}", radius: ${params.distance ?? 50}, radiusUnit: MILES }`
    : '';
  const cursor = params.cursor ? `cursor: "${params.cursor}"` : '';

  return `
query GetJobData {
    jobSearch(
      ${what}
      ${location}
      limit: 100
      ${cursor}
      sort: RELEVANCE
      ${params.filters}
    ) {${INDEED_JOB_FIELDS}
    }
}`;
}
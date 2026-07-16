// Headers/query/token ported from jobspy's Glassdoor scraper (a working
// reference confirmed live by the user: plain `requests`, no browser, real
// job data back — only the unrelated jobsPageSeoData sub-field errored on
// Glassdoor's own backend DNS, not auth/Cloudflare). Our earlier /graph
// attempts failed because of two concrete mismatches with what Glassdoor
// actually expects, not because the endpoint is dead:
//   1. Payload must be Apollo-batch-shaped — a JSON ARRAY of one operation,
//      not a bare object. Response is likewise an array; unwrap [0].
//   2. `apollographql-client-name`/`-version` headers must both be present.
// FALLBACK_CSRF_TOKEN below is used unconditionally, not as a fallback in
// the literal sense — the page it used to be scraped fresh from now 404s
// unconditionally (confirmed live), and this static value is accepted by
// /graph regardless.
export const GLASSDOOR_HEADERS: Record<string, string> = {
  authority: 'www.glassdoor.com',
  accept: '*/*',
  'accept-language': 'en-US,en;q=0.9',
  'apollographql-client-name': 'job-search-next',
  'apollographql-client-version': '4.65.5',
  'content-type': 'application/json',
  origin: 'https://www.glassdoor.com',
  referer: 'https://www.glassdoor.com/',
  'sec-ch-ua': '"Chromium";v="118", "Google Chrome";v="118", "Not=A?Brand";v="99"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"macOS"',
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'cors',
  'sec-fetch-site': 'same-origin',
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
};

export const FALLBACK_CSRF_TOKEN =
  'Ft6oHEWlRZrxDww95Cpazw:0pGUrkb2y3TyOpAIqF2vbPmUXoXVkD3oEGDVkvfeCerceQ5-n8mBg3BovySUIjmCPHCaW0H2nQVdqzbtsYqf4Q:wcqRqeegRUa9MVLJGyujVXB7vWFPjdaS1CtrrzJq-ok';

export const GD_JOB_SEARCH_QUERY = `
query JobSearchResultsQuery(
    $excludeJobListingIds: [Long!],
    $keyword: String,
    $locationId: Int,
    $locationType: LocationTypeEnum,
    $numJobsToShow: Int!,
    $pageCursor: String,
    $pageNumber: Int,
    $filterParams: [FilterParams],
    $originalPageUrl: String,
    $seoFriendlyUrlInput: String,
    $parameterUrlInput: String,
    $seoUrl: Boolean
) {
    jobListings(
        contextHolder: {
            searchParams: {
                excludeJobListingIds: $excludeJobListingIds,
                keyword: $keyword,
                locationId: $locationId,
                locationType: $locationType,
                numPerPage: $numJobsToShow,
                pageCursor: $pageCursor,
                pageNumber: $pageNumber,
                filterParams: $filterParams,
                originalPageUrl: $originalPageUrl,
                seoFriendlyUrlInput: $seoFriendlyUrlInput,
                parameterUrlInput: $parameterUrlInput,
                seoUrl: $seoUrl,
                searchType: SR
            }
        }
    ) {
        companyFilterOptions { id shortName __typename }
        filterOptions
        indeedCtk
        jobListings { ...JobView __typename }
        jobListingSeoLinks { linkItems { position url __typename } __typename }
        jobSearchTrackingKey
        jobsPageSeoData { pageMetaDescription pageTitle __typename }
        paginationCursors { cursor pageNumber __typename }
        indexablePageForSeo
        searchResultsMetadata {
            searchCriteria {
                implicitLocation { id localizedDisplayName type __typename }
                keyword
                location { id shortName localizedShortName localizedDisplayName type __typename }
                __typename
            }
            helpCenterDomain
            helpCenterLocale
            jobSerpJobOutlook { occupation paragraph __typename }
            showMachineReadableJobs
            __typename
        }
        totalJobsCount
        __typename
    }
}

fragment JobView on JobListingSearchResult {
    jobview {
        header {
            adOrderId advertiserType adOrderSponsorshipLevel ageInDays divisionEmployerName easyApply
            employer { id name shortName __typename }
            employerNameFromSearch goc gocConfidence gocId jobCountryId jobLink jobResultTrackingKey
            jobTitleText locationName locationType locId needsCommission payCurrency payPeriod
            payPeriodAdjustedPay { p10 p50 p90 __typename }
            rating salarySource savedJobId sponsored __typename
        }
        job { description importConfigId jobTitleId jobTitleText listingId __typename }
        jobListingAdminDetails {
            cpcVal importConfigId jobListingId jobSourceId userEligibleForAdminJobDetails __typename
        }
        overview { shortName squareLogoUrl __typename }
        __typename
    }
    __typename
}`;

export const GD_JOB_DETAIL_QUERY = `
query JobDetailQuery($jl: Long!, $queryString: String, $pageTypeEnum: PageTypeEnum) {
    jobview: jobView(
        listingId: $jl
        contextHolder: {queryString: $queryString, pageTypeEnum: $pageTypeEnum}
    ) {
        job { description __typename }
        __typename
    }
}`;
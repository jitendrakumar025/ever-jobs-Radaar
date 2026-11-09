/**
 * Workday tenant registry for the no-company country sweep (Spec 5029).
 *
 * Workday has no cross-tenant search: every employer runs its own
 * `{company}.wd{N}.myworkdayjobs.com/{site}`. To answer "Workday jobs in
 * India", the plugin asks every tenant here for its India-filtered jobs.
 *
 * Status (as probed on 2026-11-07 against the public CXS API):
 * - `verified`: answered with JSON and has openings in the target country.
 * - `scraped`: scraped successfully on 2026-11-06 (not yet country-probed).
 * - `tenant-only`: the tenant exists on that data centre (its data centre was
 *   in weekend maintenance; a non-existent tenant answers HTTP 422), but the
 *   career-site name is not confirmed yet.
 *
 * Runtime is defensive: a tenant that is down (maintenance page), has a wrong
 * site name (404), or has no openings in the country costs a single request
 * and is skipped. Re-probe with the Workday live smoke test and promote or
 * drop entries.
 */
export type WorkdayTenantStatus = 'verified' | 'scraped' | 'tenant-only';

export interface WorkdayTenant {
  /** `company:wdNumber:site`, the same format as `companySlug`. */
  slug: string;
  status: WorkdayTenantStatus;
}

const verified = [
  'accenture:103:AccentureCareers',
  'salesforce:12:External_Career_Site',
  // Owner-supplied 2026-11-07; 50/50 India jobs with descriptions via the country facet.
  'visa:5:visa_talent_portal',
];
const scraped = ['intel:1:External', 'crowdstrike:5:crowdstrikecareers'];
const tenantOnly = [
  'workday:5:Workday', 'nvidia:5:NVIDIAExternalCareerSite', 'mastercard:1:CorporateCareers', 'target:5:targetcareers',
  'adobe:5:external_experienced', 'cisco:5:Cisco_External', 'siemens:3:External', 'warnerbros:5:WarnerBros',
  'epicgames:5:EpicExternalSite', 'statestreet:1:Global', 'disney:5:disneycareer', 'nike:1:nke', 'pfizer:1:PfizerCareers',
  'novartis:3:Novartis_Careers', 'philips:3:jobs-and-careers', 'astrazeneca:3:Careers', 'nxp:3:careers', 'micron:1:External',
  'hp:5:ExternalCareerSite', 'analogdevices:1:External', 'citi:5:2', 'pwc:3:Global_Experienced_Careers',
  'thomsonreuters:5:External_Career_Site', 'lseg:3:Careers', 'autodesk:1:Ext', 'wk:3:External', 'paypal:1:jobs',
  'ebay:5:apply', 'relx:3:relx', 'motorolasolutions:5:Careers', 'generalmotors:5:Careers_GM', 'mcafee:1:External',
  'db:3:DBWebsite', 'barclays:3:External_Career_Site_Barclays', 'cadence:1:External_Careers', 'ciena:5:Careers',
  'spgi:5:SPGI_Careers', 'blackrock:1:BlackRock_Professional', 'nasdaq:1:Global_External_Site', 'mmc:1:MMC',
  'sanofi:3:SanofiCareers', 'gsk:5:GSKCareers', 'medtronic:1:MedtronicCareers', 'mdlz:3:External', 'stryker:1:StrykerCareers',
  'baxter:1:baxter', 'abbott:5:abbottcareers', 'heinz:1:KraftHeinz_Careers', '3m:1:Search', 'kimberlyclark:1:GLOBAL',
  'cat:5:CaterpillarCareers', 'jci:5:JCI', 'ag:3:Airbus', 'globalhr:5:REC_RTX_Ext_Gateway', 'carrier:5:jobs',
  'chevron:5:jobs', 'lowes:5:LWS_External_CS', 'homedepot:5:CareerDepot', 'maersk:3:Maersk_Careers', 'kla:1:Search',
  'fiserv:5:EXT', 'marvell:1:MarvellCareers', 'tsys:1:TSYS', 'transunion:5:TransUnion', 'broadridge:5:Careers',
  'kyndryl:5:KyndrylProfessionalCareers', 'redhat:5:jobs', 'elevancehealth:1:ANT', 'humana:5:Humana_External_Career_Site',
  'cardinalhealth:1:EXT', 'mckesson:3:External_Careers', 'equifax:5:External', 'iqvia:1:IQVIA', 'cigna:5:cignacareers',
  'thermofisher:5:ThermoFisherCareers', 'labcorp:1:External', 'ntrs:1:northerntrust', 'zoetis:5:zoetis', 'invesco:1:IVZ',
  'franklintempleton:5:Primary-External-1', 'pru:5:Careers', 'travelers:5:External', 'synchronyfinancial:5:careers',
  'troweprice:5:TRowePrice', 'broadcom:1:External',
];

export const WORKDAY_TENANTS: ReadonlyArray<WorkdayTenant> = [
  ...verified.map((slug) => ({ slug, status: 'verified' as const })),
  ...scraped.map((slug) => ({ slug, status: 'scraped' as const })),
  ...tenantOnly.map((slug) => ({ slug, status: 'tenant-only' as const })),
];

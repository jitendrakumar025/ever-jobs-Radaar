import { JobType, getJobTypeFromString } from '@ever-jobs/models';

/**
 * Shared job-type inference (Spec 5026).
 *
 * Most source plugins never set `JobPostDto.jobType`. Some carry a raw
 * `employmentType` string (`FULL_TIME`, `Full-time`, `Contractor`, …) and
 * the rest only have a title. Downstream consumers then default to
 * "full-time", so internships and contracts are mislabelled. These helpers
 * fill `jobType` from the best evidence available, in this order:
 *
 *   1. the plugin's own `jobType` (never overridden);
 *   2. the raw `employmentType` string;
 *   3. strong signals in the title.
 *
 * When there is no evidence the result is `null`. We never guess
 * "full-time", because absence of evidence is not evidence.
 */

/** Extra spellings seen in the wild that the enum alias table does not cover. */
const EMPLOYMENT_TYPE_ALIASES: Readonly<Record<string, JobType>> = {
  fulltime: JobType.FULL_TIME,
  full_time: JobType.FULL_TIME,
  permanent: JobType.FULL_TIME,
  regular: JobType.FULL_TIME,
  parttime: JobType.PART_TIME,
  part_time: JobType.PART_TIME,
  contract: JobType.CONTRACT,
  contractor: JobType.CONTRACT,
  contracttohire: JobType.CONTRACT,
  freelance: JobType.CONTRACT,
  freelancer: JobType.CONTRACT,
  temporary: JobType.TEMPORARY,
  temp: JobType.TEMPORARY,
  seasonal: JobType.TEMPORARY,
  intern: JobType.INTERNSHIP,
  internship: JobType.INTERNSHIP,
  werkstudent: JobType.INTERNSHIP,
  apprenticeship: JobType.INTERNSHIP,
  volunteer: JobType.VOLUNTEER,
  perdiem: JobType.PER_DIEM,
};

const SPLIT_RE = /[,/|;]+|\s+(?:or|and|&)\s+/i;

/**
 * Parse a raw employment-type label (possibly a list such as
 * `"FULL_TIME, CONTRACTOR"` or `"Full-time / Part-time"`) into JobType values.
 * Unknown labels are ignored. Returns `[]` when nothing is recognised.
 */
export function parseEmploymentTypes(raw: string | null | undefined): JobType[] {
  if (!raw) return [];
  const out = new Set<JobType>();
  for (const part of raw.split(SPLIT_RE)) {
    const key = part.trim().toLowerCase().replace(/[\s-]+/g, '');
    if (!key) continue;
    const mapped =
      EMPLOYMENT_TYPE_ALIASES[key] ??
      EMPLOYMENT_TYPE_ALIASES[key.replace(/_/g, '')] ??
      getJobTypeFromString(key.replace(/_/g, ''));
    if (mapped) out.add(mapped);
  }
  return [...out];
}

/*
 * Title signals. They are deliberately conservative: a false positive
 * (e.g. "Contract Manager" → contract) is worse than a miss, because it
 * would hide a full-time role from candidates filtering on full-time.
 */
const INTERN_TITLE_RE = /\b(?:interns?|internship|werkstudent(?:in)?|praktikum|praktikant(?:in)?|apprentice(?:ship)?)\b/i;
const PART_TIME_TITLE_RE = /\bpart[\s-]?time\b/i;
const FREELANCE_TITLE_RE = /\b(?:freelance|freelancer|contract[\s-]to[\s-]hire|independent contractor)\b/i;
/** "contract"/"temporary" only count when used as a qualifier: "(Contract)", "- Contract", "[Temp]". */
const QUALIFIER_CONTRACT_RE = /(?:[([]\s*[^)\]]*\b(?:contract|contractor)\b[^)\]]*[)\]])|(?:[-–|:]\s*(?:contract|contractor)\s*(?:role|position)?\s*$)/i;
const QUALIFIER_TEMP_RE = /(?:[([]\s*[^)\]]*\b(?:temp|temporary|seasonal)\b[^)\]]*[)\]])|(?:^\s*(?:temp|temporary|seasonal)\s*[-–:])|(?:[-–|:]\s*(?:temp|temporary|seasonal)\s*$)/i;

/** Infer job types from strong title signals only. Returns `[]` when the title says nothing. */
export function inferJobTypesFromTitle(title: string | null | undefined): JobType[] {
  if (!title) return [];
  const out: JobType[] = [];
  if (INTERN_TITLE_RE.test(title)) out.push(JobType.INTERNSHIP);
  if (PART_TIME_TITLE_RE.test(title)) out.push(JobType.PART_TIME);
  if (FREELANCE_TITLE_RE.test(title) || QUALIFIER_CONTRACT_RE.test(title)) out.push(JobType.CONTRACT);
  if (QUALIFIER_TEMP_RE.test(title)) out.push(JobType.TEMPORARY);
  return out;
}

export interface JobTypeEvidence {
  jobType?: JobType[] | null;
  employmentType?: string | null;
  title?: string | null;
}

/**
 * Resolve the job types for a posting from the evidence it carries.
 * Returns `null` when nothing is known (so callers can leave the field unset).
 */
export function inferJobTypes(job: JobTypeEvidence): JobType[] | null {
  if (job.jobType && job.jobType.length > 0) return job.jobType;
  const fromEmployment = parseEmploymentTypes(job.employmentType);
  if (fromEmployment.length > 0) return fromEmployment;
  const fromTitle = inferJobTypesFromTitle(job.title);
  return fromTitle.length > 0 ? fromTitle : null;
}

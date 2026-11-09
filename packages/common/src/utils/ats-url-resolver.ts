/**
 * Spec 5032: map a job or careers-page URL to the ATS plugin that serves it
 * and the `companySlug` that plugin expects. Pure; no network.
 */
export type AtsUrlResolution =
  | { site: string; companySlug: string }
  | { unsupported: string };

interface Rule {
  site: string;
  /** Matched against `host + pathname` (host lowercased). */
  re: RegExp;
  slug: (m: RegExpMatchArray, u: URL) => string | null;
}

const sub = (m: RegExpMatchArray) => m[1];
const NOT_A_TENANT = new Set(['www', 'app', 'api', 'jobs', 'careers', 'apply', 'static', 'cdn', 'help', 'support']);

const RULES: Rule[] = [
  { site: 'greenhouse', re: /^(?:job-)?boards(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([a-z0-9_-]+)/i, slug: sub },
  { site: 'lever', re: /^jobs(?:\.eu)?\.lever\.co\/([^/?#]+)/i, slug: sub },
  { site: 'ashby', re: /^jobs\.ashbyhq\.com\/([^/?#]+)/i, slug: (m) => decodeURIComponent(m[1]) },
  { site: 'workable', re: /^apply\.workable\.com\/([^/?#]+)/i, slug: (m) => (m[1].toLowerCase() === 'j' ? null : m[1]) },
  { site: 'smartrecruiters', re: /^(?:jobs|careers)\.smartrecruiters\.com\/([^/?#]+)/i, slug: sub },
  { site: 'bamboohr', re: /^([a-z0-9-]+)\.bamboohr\.com\//i, slug: sub },
  { site: 'recruitee', re: /^([a-z0-9-]+)\.recruitee\.com\//i, slug: sub },
  { site: 'breezyhr', re: /^([a-z0-9-]+)\.breezy\.hr\//i, slug: sub },
  { site: 'jazzhr', re: /^([a-z0-9-]+)\.applytojob\.com\//i, slug: sub },
  { site: 'keka', re: /^([a-z0-9-]+)\.keka\.com\//i, slug: sub },
  { site: 'eightfold', re: /^([a-z0-9-]+)\.eightfold\.ai\//i, slug: sub },
  { site: 'factorial', re: /^([a-z0-9-]+)\.factorialhr\.com\//i, slug: sub },
  { site: 'greythr', re: /^([a-z0-9-]+)\.greythr\.com\//i, slug: sub },
  { site: 'pinpoint', re: /^([a-z0-9-]+)\.pinpointhq\.com\//i, slug: sub },
  { site: 'personio', re: /^([a-z0-9-]+)\.jobs\.personio\.(?:de|com)\//i, slug: sub },
  { site: 'icims', re: /^([a-z0-9-]+)\.icims\.com\//i, slug: sub },
  { site: 'teamtailor', re: /^([a-z0-9-]+)\.teamtailor\.com\//i, slug: sub },
  {
    site: 'zohorecruit',
    re: /^([a-z0-9-]+)\.zohorecruit\.(com|in|eu|com\.au|jp)\//i,
    slug: (m) => (m[2].toLowerCase() === 'com' ? m[1] : `${m[1]}.zohorecruit.${m[2]}`.toLowerCase()),
  },
  { site: 'manatal', re: /^(?:www\.)?careers-page\.com\/([^/?#]+)/i, slug: sub },
  {
    site: 'workday',
    re: /^([a-z0-9-]+)\.wd(\d+)\.myworkdayjobs\.com\/(?:wday\/cxs\/[a-z0-9-]+\/)?(?:[a-z]{2}-[a-z]{2}\/)?([^/?#]+)/i,
    slug: (m) => (/^(job|jobs|details|login)$/i.test(m[3]) ? null : `${m[1]}:${m[2]}:${m[3]}`),
  },
  { site: 'dover', re: /^jobs\.dover\.com\/([^/?#]+)/i, slug: sub },
  { site: 'dover', re: /^app\.dover\.com\/(?:jobs|apply)\/([^/?#]+)/i, slug: sub },
  { site: 'taleo', re: /^([a-z0-9-]+)\.taleo\.net\/careersection\/([^/?#]+)/i, slug: (m) => `${m[1]}:${m[2]}` },
  { site: 'rippling', re: /^ats\.rippling\.com\/([^/?#]+)/i, slug: sub },
  { site: 'jobvite', re: /^jobs\.jobvite\.com\/([^/?#]+)/i, slug: sub },
  { site: 'join_com', re: /^join\.com\/companies\/([^/?#]+)/i, slug: sub },
];

/** Hosts we recognise as an ATS but whose links carry no company identifier. */
const NO_COMPANY_HINTS: Array<[RegExp, string]> = [
  [/^apply\.workable\.com\/j\//i, 'Workable short link (/j/{id}) has no company; open it and copy the apply.workable.com/{company}/… URL'],
  [/^jobs\.dover\.com\/?$/i, 'Dover board link has no company; use jobs.dover.com/{company}/{jobId}'],
];

export function resolveAtsFromUrl(raw: string): AtsUrlResolution {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { unsupported: 'not a valid URL' };
  }
  const key = `${u.hostname.toLowerCase()}${u.pathname}`;
  for (const [re, reason] of NO_COMPANY_HINTS) if (re.test(key)) return { unsupported: reason };

  for (const rule of RULES) {
    const m = key.match(rule.re);
    if (!m) continue;
    const slug = rule.slug(m, u);
    if (!slug || NOT_A_TENANT.has(slug.toLowerCase())) continue;
    return { site: rule.site, companySlug: slug };
  }

  if (u.searchParams.has('gh_jid')) {
    return { unsupported: 'Greenhouse job on a custom domain; the board slug is not in the URL (find the boards.greenhouse.io/{slug} link)' };
  }
  return { unsupported: `no supported ATS recognised for host ${u.hostname}` };
}

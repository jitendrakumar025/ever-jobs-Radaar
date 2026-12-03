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

/**
 * Greenhouse's application page for one job on a board. Companies that embed
 * their board on their own site (Stripe, Okta, Databricks…) publish
 * `absolute_url`s on that site (`?gh_jid=`), and their hosted job page
 * redirects there too; this page never redirects, so it lands on the form.
 * A closed job redirects to `…&error=true`, which liveness reads as expired.
 */
export function greenhouseApplyUrl(board: string, jobId: string | number): string {
  return `https://job-boards.greenhouse.io/embed/job_app?for=${encodeURIComponent(board)}&token=${encodeURIComponent(String(jobId))}`;
}

const hostIs = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

export interface EmbeddedAtsJob {
  ats: 'greenhouse' | 'ashby';
  jobId: string;
  /** The company site's host, lowercased, without `www.`. */
  host: string;
}

/**
 * A Greenhouse or Ashby job embedded on a company's own careers page
 * (`acme.com/careers?gh_jid=123`, `acme.com/jobs?ashby_jid=<uuid>`).
 * null for anything else, including links already on the ATS.
 */
export function embeddedAtsJob(raw: string | null | undefined): EmbeddedAtsJob | null {
  let u: URL;
  try {
    u = new URL(String(raw ?? '').trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const gh = u.searchParams.get('gh_jid');
  if (gh && /^\d{3,20}$/.test(gh) && !hostIs(host, 'greenhouse.io')) return { ats: 'greenhouse', jobId: gh, host };
  const ashby = u.searchParams.get('ashby_jid');
  if (ashby && /^[0-9a-f-]{36}$/i.test(ashby) && !hostIs(host, 'ashbyhq.com')) return { ats: 'ashby', jobId: ashby.toLowerCase(), host };
  return null;
}

const SITE_LABELS = new Set(['www', 'careers', 'career', 'jobs', 'job', 'boards', 'apply', 'join', 'work', 'talent', 'hiring', 'en', 'us', 'in']);

/**
 * Board/org slugs a careers host is likely to use, most likely first:
 * "careers.airbnb.com" → ["airbnb", "airbnbcom"], "observe.ai" → ["observe", "observeai"].
 * Only guesses: callers confirm one against the ATS before using it.
 */
export function boardSlugGuesses(host: string): string[] {
  const labels = host.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (labels.length < 2) return [];
  const ccSecondLevel = labels.length > 2 && labels[labels.length - 1].length === 2 &&
    /^(co|com|org|net|ac|gov|edu)$/.test(labels[labels.length - 2]);
  const suffix = labels.splice(ccSecondLevel ? -2 : -1);
  const name = labels.filter((l) => !SITE_LABELS.has(l)).pop();
  if (!name) return [];
  const guesses = [name, name.replace(/-/g, ''), `${name}${suffix.join('')}`];
  return [...new Set(guesses.filter((g) => /^[a-z0-9][a-z0-9-]{0,62}$/.test(g)))].slice(0, 3);
}

/** Minimal GET used to confirm a guess: resolves to the status and parsed body, never throws on 4xx. */
export type AtsProbe = (url: string) => Promise<{ status: number; data: any }>;

/**
 * Turns embedded Greenhouse/Ashby links into the ATS's own job URL, where
 * the board can be confirmed: a board-slug guess is accepted only when the
 * ATS's public API lists that exact job under it. Remembers each host's
 * board (or that none was found) for the resolver's lifetime, so a host
 * costs at most three API reads. Anything else comes back unchanged.
 */
export class EmbeddedAtsUrlResolver {
  private readonly boards = new Map<string, Promise<string | null>>();
  private readonly ashbyJobs = new Map<string, Promise<Set<string> | null>>();

  constructor(private readonly probe: AtsProbe) {}

  async resolve(raw: string): Promise<string> {
    const job = embeddedAtsJob(raw);
    if (!job) return raw;
    const key = `${job.ats}:${job.host}`;
    let board = this.boards.get(key);
    if (!board) {
      board = this.findBoard(job);
      this.boards.set(key, board);
    }
    const slug = await board;
    if (!slug) return raw;
    if (job.ats === 'greenhouse') return greenhouseApplyUrl(slug, job.jobId);
    const ids = await this.ashbyBoard(slug);
    return ids?.has(job.jobId) ? `https://jobs.ashbyhq.com/${encodeURIComponent(slug)}/${job.jobId}` : raw;
  }

  private async findBoard(job: EmbeddedAtsJob): Promise<string | null> {
    for (const guess of boardSlugGuesses(job.host)) {
      try {
        if (job.ats === 'greenhouse') {
          const res = await this.probe(`https://boards-api.greenhouse.io/v1/boards/${guess}/jobs/${job.jobId}`);
          if (res.status === 200 && String(res.data?.id) === job.jobId) return guess;
        } else if ((await this.ashbyBoard(guess))?.has(job.jobId)) {
          return guess;
        }
      } catch {
        // A failed read is a miss, never a board.
      }
    }
    return null;
  }

  private ashbyBoard(org: string): Promise<Set<string> | null> {
    let ids = this.ashbyJobs.get(org);
    if (!ids) {
      ids = this.fetchAshbyJobIds(org);
      this.ashbyJobs.set(org, ids);
    }
    return ids;
  }

  private async fetchAshbyJobIds(org: string): Promise<Set<string> | null> {
    try {
      const res = await this.probe(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(org)}`);
      if (res.status !== 200 || !Array.isArray(res.data?.jobs)) return null;
      return new Set<string>(res.data.jobs.map((j: { id?: string }) => String(j.id ?? '').toLowerCase()));
    } catch {
      return null;
    }
  }
}

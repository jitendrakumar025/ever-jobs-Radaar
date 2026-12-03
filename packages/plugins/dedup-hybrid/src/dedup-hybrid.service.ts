import { createHash } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  CanonicalJob,
  DedupInputError,
  DedupMetrics,
  DedupResult,
  FieldWithProvenance,
  IDedupEngine,
  JobPostDto,
  Site,
  SourceObservation,
  provenance,
} from '@ever-jobs/models';
import { canonicalJobId, canonicalKey, normalizeCompany, normalizeLocation, normalizeTitle } from '@ever-jobs/common';

import { HashStrategy } from './strategies/hash-strategy';
import { MinHashStrategy } from './strategies/minhash-strategy';
import { ClusterPartition, DedupHybridOptions, IDedupStrategy, PreparedJob } from './types';
import { UnionFind } from './union-find';

/**
 * Default hybrid dedup engine — Spec 003 / FR-1.
 *
 * Pipeline (each stage further merges clusters from the previous stage):
 *
 *  1. {@link HashStrategy} — exact `canonicalJobId` bucketing (O(N), fast path).
 *  2. {@link MinHashStrategy} — MinHash + LSH near-duplicate detection on
 *     long-form text (description, falling back to title + company).
 *
 * The service:
 *  - validates inputs (rejects entries missing `title` or `companyName`)
 *  - prepares each input once (canonical key + id)
 *  - runs strategies in order, unioning partitions via {@link UnionFind}
 *  - emits one `CanonicalJob` per cluster, picking the first observation as
 *    the field winner (replaced by `IMergeResolver` when Phase 4 lands)
 *  - returns a `DedupResult` envelope with assignments + metrics
 */
@Injectable()
export class DedupHybridService implements IDedupEngine {
  private readonly logger = new Logger(DedupHybridService.name);
  private readonly strategies: ReadonlyArray<IDedupStrategy> = [
    new HashStrategy(),
    new MinHashStrategy(),
  ];
  private readonly options: Required<DedupHybridOptions> = {
    rejectInvalid: true,
  };

  async dedup(jobs: ReadonlyArray<JobPostDto>): Promise<DedupResult> {
    const start = Date.now();
    const errors: DedupInputError[] = [];
    const prepared: PreparedJob[] = [];
    const inputCount = jobs.length;

    // Pass 1 — validate + prepare. We keep `prepared` indices contiguous so
    // strategies can use a typed-array Union-Find later.
    for (let i = 0; i < inputCount; i++) {
      const raw = jobs[i];
      if (!raw || !raw.title || !raw.companyName) {
        if (this.options.rejectInvalid) {
          errors.push({
            inputIndex: i,
            code: 'ERR_DEDUP_INVALID_INPUT',
            message: 'job is missing required title or companyName',
          });
          continue;
        }
      }

      const keyInput = {
        title: raw.title ?? '',
        company: raw.companyName ?? '',
        location: raw.location ? formatLocation(raw.location) : '',
      };
      prepared.push({
        index: i,
        canonicalKey: canonicalKey(keyInput),
        canonicalJobId: canonicalJobId(keyInput),
        raw,
      });
    }

    // Pass 2 — run strategies; union all partitions in a single Union-Find.
    // Unions go through the same-site guard: two postings from one site
    // merge only when their full titles match (see SameSiteTitleGuard).
    const uf = new UnionFind(prepared.length);
    const guard = new SameSiteTitleGuard(uf, prepared);
    const indexToPos = new Map<number, number>();
    for (let pos = 0; pos < prepared.length; pos++) {
      indexToPos.set(prepared[pos].index, pos);
    }
    for (const strategy of this.strategies) {
      const partition: ClusterPartition = strategy.cluster(prepared);
      for (const cluster of partition.clusters) {
        if (cluster.length < 2) continue;
        // A member joins the first group it is compatible with, else it
        // starts its own group within this cluster.
        const anchors: number[] = [];
        for (const index of cluster) {
          const pos = indexToPos.get(index);
          if (pos === undefined) continue;
          if (!anchors.some((anchor) => guard.tryUnion(anchor, pos))) anchors.push(pos);
        }
      }
    }

    // Pass 3 — materialise canonical records.
    const clusters = uf.toClusters();
    const mergedAt = new Date().toISOString();
    const canonical: CanonicalJob[] = [];
    const assignments: (string | null)[] = new Array(inputCount).fill(null);
    const usedIds = new Set<string>();

    for (const cluster of clusters) {
      const observations: SourceObservation[] = [];
      const head = prepared[cluster[0]];
      const canonId = distinctCanonicalId(head, usedIds);
      usedIds.add(canonId);
      const fields: Record<string, FieldWithProvenance<unknown>> = {};

      for (const pos of cluster) {
        const job = prepared[pos];
        const obs = jobToObservation(job.raw);
        if (obs) observations.push(obs);
      }

      // Phase-3 default merge: head wins for every field. Phase 4 introduces
      // `IMergeResolver` for ATS > company > board > niche precedence.
      const headSite = (head.raw.site as Site) ?? observations[0]?.site ?? Site.LINKEDIN;
      const headSourceId = String(head.raw.id ?? observations[0]?.sourceJobId ?? '');
      const observedAt = observations[0]?.observedAt ?? mergedAt;

      const titleVal = normalizeTitle(head.raw.title ?? '');
      const companyVal = normalizeCompany(head.raw.companyName ?? '');
      const locationVal = head.raw.location ? normalizeLocation(formatLocation(head.raw.location)) : '';

      fields['title'] = provenance(titleVal, headSite, headSourceId, observedAt);
      fields['company'] = provenance(companyVal, headSite, headSourceId, observedAt);
      fields['location'] = provenance(locationVal, headSite, headSourceId, observedAt);
      fields['url'] = provenance(head.raw.jobUrl, headSite, headSourceId, observedAt);
      if (head.raw.description) {
        fields['description'] = provenance(head.raw.description, headSite, headSourceId, observedAt);
      }

      const record: CanonicalJob = {
        canonicalJobId: canonId,
        title: titleVal,
        company: companyVal,
        location: locationVal,
        description: head.raw.description ?? undefined,
        url: head.raw.jobUrl,
        sources: observations,
        fields,
        mergedAt,
      };
      canonical.push(record);

      for (const pos of cluster) {
        assignments[prepared[pos].index] = canonId;
      }
    }

    const metrics: DedupMetrics = {
      inputCount,
      outputCount: canonical.length,
      mergedPairs: prepared.length - canonical.length,
      elapsedMs: Date.now() - start,
    };

    if (errors.length > 0) {
      this.logger.warn(
        `dedup rejected ${errors.length} of ${inputCount} inputs (missing title/company)`,
      );
    }

    return {
      canonical,
      assignments,
      errors,
      metrics,
    };
  }
}

/**
 * Title as a site lists it: lower-case letters and digits only, bracketed
 * qualifiers kept. "AI Trainer (Life Sciences)" and "AI Trainer (Physical
 * Sciences)" differ here, though the canonical key strips the brackets.
 */
export function sameSiteTitleKey(title: string | null | undefined): string {
  return (title ?? '')
    .toLowerCase()
    .replace(/&amp;/g, '&')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Union-Find wrapper that keeps one rule: a cluster never holds two postings
 * from the same site with different titles. A site lists a repost under the
 * same title; different titles there are different jobs, however alike the
 * descriptions (a company's template) or canonical keys (bracketed
 * specialities). Cross-site merges are unaffected. A production sample
 * (2026-11-10) lost ~85 of 1,461 distinct jobs this way, e.g. one company's
 * four "AI Trainer (…)" roles and a support role in Turkish and in Czech.
 */
class SameSiteTitleGuard {
  /** Root position → site → the one title key that site has in the group. */
  private readonly titles = new Map<number, Map<string, string>>();

  constructor(
    private readonly uf: UnionFind,
    prepared: ReadonlyArray<PreparedJob>,
  ) {
    prepared.forEach((job, pos) => {
      const site = job.raw.site ? String(job.raw.site) : '';
      this.titles.set(pos, site ? new Map([[site, sameSiteTitleKey(job.raw.title)]]) : new Map());
    });
  }

  /** Merges the groups of `a` and `b` unless that breaks the rule. Returns whether they now share a group. */
  tryUnion(a: number, b: number): boolean {
    const ra = this.uf.find(a);
    const rb = this.uf.find(b);
    if (ra === rb) return true;
    const ta = this.titles.get(ra)!;
    const tb = this.titles.get(rb)!;
    const [small, large] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
    for (const [site, title] of small) {
      const other = large.get(site);
      if (other !== undefined && other !== title) return false;
    }
    this.uf.union(ra, rb);
    const root = this.uf.find(ra);
    for (const [site, title] of small) large.set(site, title);
    this.titles.delete(ra);
    this.titles.delete(rb);
    this.titles.set(root, large);
    return true;
  }
}

/**
 * The head's canonical id, or a deterministic variant when an earlier
 * cluster already holds it. Clusters the guard kept apart can share a
 * canonical key ("AI Trainer (…)" strips to "ai trainer"), and callers
 * collapse output by id, so each cluster needs its own.
 */
function distinctCanonicalId(head: PreparedJob, used: ReadonlySet<string>): string {
  if (!used.has(head.canonicalJobId)) return head.canonicalJobId;
  const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
  const byTitle = sha(`${head.canonicalKey}#${sameSiteTitleKey(head.raw.title)}`);
  if (!used.has(byTitle)) return byTitle;
  return sha(`${head.canonicalKey}#${head.raw.site ?? ''}:${head.raw.id ?? head.raw.jobUrl ?? head.index}`);
}

/**
 * Build a `SourceObservation` from a `JobPostDto`. Returns `null` if the DTO
 * lacks the bare-minimum identity fields (`site`, `jobUrl`).
 */
function jobToObservation(raw: JobPostDto): SourceObservation | null {
  if (!raw.site || !raw.jobUrl) return null;
  return {
    site: raw.site as Site,
    sourceJobId: String(raw.id ?? raw.atsId ?? raw.jobUrl),
    url: raw.jobUrl,
    observedAt: typeof raw.datePosted === 'string' ? raw.datePosted : new Date().toISOString(),
    rawTitle: raw.title,
  };
}

/**
 * Render `LocationDto` into the flat string the canonicaliser expects.
 * `displayLocation()` is the canonical UI rendering already; we lean on it
 * here to avoid drifting from the user-visible shape.
 */
function formatLocation(loc: NonNullable<JobPostDto['location']>): string {
  if (typeof (loc as { displayLocation?: () => string }).displayLocation === 'function') {
    return (loc as { displayLocation: () => string }).displayLocation();
  }
  const parts: string[] = [];
  if (loc.city) parts.push(loc.city);
  if (loc.state) parts.push(loc.state);
  if (loc.country) parts.push(typeof loc.country === 'string' ? loc.country : String(loc.country));
  return parts.join(', ');
}

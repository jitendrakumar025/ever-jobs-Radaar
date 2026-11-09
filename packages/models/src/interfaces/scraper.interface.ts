import { ScraperInputDto } from '../dtos/scraper-input.dto';
import { JobResponseDto } from '../dtos/job-response.dto';
import type { LivenessVerdict } from './liveness-checker.interface';

/**
 * A previously scraped job to re-check (Spec 5028). `sourceJobId` is the
 * plugin's own `JobPostDto.id` (e.g. "gh-8172487"); `companySlug` is the
 * tenant the job was scraped from, when the caller knows it.
 */
export interface LivenessJobRef {
  url: string;
  sourceJobId?: string | null;
  companySlug?: string | null;
}

/**
 * Interface that every source scraper service must implement.
 */
export interface IScraper {
  scrape(input: ScraperInputDto): Promise<JobResponseDto>;

  /**
   * Optional, Spec 5028: a definitive "is this job still open?" check through
   * the source's own API (e.g. an ATS job-by-id endpoint). Return `null` when
   * the ref lacks what is needed (no tenant slug, unknown id format); the
   * caller then falls back to the generic HTTP liveness checker.
   * Must not throw.
   */
  checkLiveness?(job: LivenessJobRef): Promise<LivenessVerdict | null>;
}

/**
 * Injection token used to register all scraper services.
 */
export const SCRAPER_TOKEN = 'SCRAPER';

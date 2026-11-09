import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** Max URLs per `POST /api/sources/resolve` call (Spec 5032). */
export const SOURCES_RESOLVE_MAX_URLS = 50;

export class SourcesResolveRequestDto {
  @ApiProperty({ type: [String], description: 'Job or careers-page URLs to resolve to an ATS + companySlug' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SOURCES_RESOLVE_MAX_URLS)
  @IsString({ each: true })
  urls!: string[];

  @ApiPropertyOptional({ description: 'Run each resolved plugin once to confirm it returns jobs (default true)' })
  @IsOptional()
  @IsBoolean()
  verify?: boolean;

  @ApiPropertyOptional({ description: 'Optional location passed to the verification scrape (e.g. "India")' })
  @IsOptional()
  @IsString()
  location?: string;
}

export type SourcesResolveStatus = 'ok' | 'no_jobs' | 'unsupported' | 'unknown_site' | 'error' | 'resolved';

export interface SourcesResolveResult {
  url: string;
  status: SourcesResolveStatus;
  site?: string;
  companySlug?: string;
  jobs?: number;
  indiaJobs?: number;
  companyName?: string | null;
  sampleTitle?: string | null;
  reason?: string;
}

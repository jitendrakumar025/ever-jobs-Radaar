import { IsArray, IsOptional, IsString, ArrayMaxSize, ArrayMinSize, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** Max jobs per `POST /api/liveness/check` call (Spec 5028). */
export const LIVENESS_CHECK_MAX_BATCH = 200;

export class LivenessJobRefDto {
  @ApiProperty({ description: 'Job URL to verify (the stored external/apply URL)' })
  @IsString()
  url!: string;

  @ApiPropertyOptional({ description: 'Source site key (e.g. "greenhouse"); enables the source-specific check' })
  @IsOptional()
  @IsString()
  site?: string;

  @ApiPropertyOptional({ description: 'The plugin job id from the original scrape (e.g. "gh-8172487")' })
  @IsOptional()
  @IsString()
  sourceJobId?: string;

  @ApiPropertyOptional({ description: 'ATS tenant slug the job was scraped from (e.g. "stripe")' })
  @IsOptional()
  @IsString()
  companySlug?: string;
}

export class LivenessCheckRequestDto {
  @ApiProperty({ type: [LivenessJobRefDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(LIVENESS_CHECK_MAX_BATCH)
  @ValidateNested({ each: true })
  @Type(() => LivenessJobRefDto)
  jobs!: LivenessJobRefDto[];
}

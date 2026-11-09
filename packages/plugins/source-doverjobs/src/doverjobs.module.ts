import { Module } from '@nestjs/common';
import { DoverJobsService } from './doverjobs.service';

@Module({
  providers: [DoverJobsService],
  exports: [DoverJobsService],
})
export class DoverJobsModule {}

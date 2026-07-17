import { Module } from '@nestjs/common';
import { YCombinatorService } from './ycombinator.service';

@Module({
  providers: [YCombinatorService],
  exports: [YCombinatorService],
})
export class YCombinatorModule {}
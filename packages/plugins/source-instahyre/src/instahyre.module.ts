import { Module } from '@nestjs/common';
import { InstahyreService } from './instahyre.service';

@Module({
  providers: [InstahyreService],
  exports: [InstahyreService],
})
export class InstahyreModule {}
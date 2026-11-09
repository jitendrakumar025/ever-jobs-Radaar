import { Module } from '@nestjs/common';
import { ASYNC_SEARCH_STORE_TOKEN } from '@ever-jobs/models';
import { MongoAsyncSearchStore } from './mongo-async-search.store';

@Module({
  providers: [MongoAsyncSearchStore, { provide: ASYNC_SEARCH_STORE_TOKEN, useExisting: MongoAsyncSearchStore }],
  exports: [ASYNC_SEARCH_STORE_TOKEN],
})
export class StoreAsyncMongoModule {}

import type { ScraperInputDto } from '../dtos';

export const ASYNC_SEARCH_STORE_TOKEN = Symbol.for('ever-jobs.async-search-store');
export interface AsyncSearchRequest {
  input: ScraperInputDto;
  // Legacy Mongo records can contain null for originally omitted options.
  dedup?: string | null;
  liveness?: string | null;
  legitimacy?: string | null;
}
export interface AsyncSearchResult {
  count: number;
  jobs: unknown[];
  [key: string]: unknown;
}
export interface AsyncSearchRecord {
  status: 'pending' | 'done' | 'failed' | 'acknowledged';
  createdAt: number;
  result?: AsyncSearchResult;
  error?: string;
}
export interface AsyncSearchClaim {
  id: string;
  owner: string;
  request: AsyncSearchRequest;
}
export interface IAsyncSearchStore {
  create(request: AsyncSearchRequest): Promise<string>;
  get(id: string): Promise<AsyncSearchRecord | undefined>;
  claim(): Promise<AsyncSearchClaim | null>;
  renew(claim: AsyncSearchClaim): Promise<boolean>;
  restore(claim: AsyncSearchClaim): Promise<boolean>;
  complete(claim: AsyncSearchClaim, result: AsyncSearchResult): Promise<void>;
  fail(claim: AsyncSearchClaim, error: string): Promise<void>;
  acknowledge(id: string): Promise<'acknowledged' | 'missing' | 'conflict'>;
  cleanupAcknowledged(): Promise<void>;
}

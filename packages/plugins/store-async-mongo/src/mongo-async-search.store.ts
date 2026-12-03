import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Collection, Db, GridFSBucket, MongoClient, ObjectId } from 'mongodb';
import { z } from 'zod';
import {
  AsyncSearchClaim, AsyncSearchRecord, AsyncSearchRequest, AsyncSearchResult, IAsyncSearchStore,
} from '@ever-jobs/models';

interface Manifest {
  _id: string;
  request: AsyncSearchRequest;
  status: AsyncSearchRecord['status'];
  createdAt: Date;
  updatedAt: Date;
  leaseUntil: Date;
  owner?: string;
  fileId?: ObjectId;
  uploadIds: ObjectId[];
  error?: string;
  cleanupPending?: boolean;
  acknowledgedAt?: Date;
}
const BUCKET = 'everJobsAsyncResults';
const LEASE_MS = 180_000;
const resultSchema = z.object({ count: z.number().int().nonnegative(), jobs: z.array(z.unknown()) }).passthrough();

@Injectable()
export class MongoAsyncSearchStore implements IAsyncSearchStore, OnModuleInit, OnModuleDestroy {
  private client?: MongoClient;
  private db!: Db;
  private manifests!: Collection<Manifest>;
  private bucket!: GridFSBucket;

  async onModuleInit(): Promise<void> {
    const uri = process.env.ASYNC_SEARCH_MONGODB_URI;
    const database = process.env.ASYNC_SEARCH_MONGODB_DB;
    if (!uri || !database) throw new Error('ASYNC_SEARCH_MONGODB_URI and ASYNC_SEARCH_MONGODB_DB are required for durable async searches');
    this.client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000, writeConcern: { w: 'majority' }, retryWrites: true });
    await this.client.connect();
    await this.initialize(this.client.db(database));
  }

  /** Separate initializer allows tests to use an isolated database. */
  async initialize(db: Db): Promise<void> {
    this.db = db;
    this.manifests = db.collection<Manifest>('EverJobsAsyncSearch');
    this.bucket = new GridFSBucket(db, { bucketName: BUCKET, writeConcern: { w: 'majority' } });
    await this.manifests.createIndex({ status: 1, leaseUntil: 1, createdAt: 1 });
    await this.manifests.createIndex({ status: 1, cleanupPending: 1 });
    // No TTL index: unacknowledged results must not disappear while a consumer is down.
  }

  async onModuleDestroy(): Promise<void> { await this.client?.close(); }

  /**
   * Spec 5034: a client key becomes the search id. A client whose response
   * was lost (e.g. held by the ingress during a cold start until the client
   * timed out) retries with the same key and gets the original search back.
   */
  async create(request: AsyncSearchRequest, key?: string): Promise<string> {
    const id = key ?? randomUUID();
    try {
      await this.manifests.insertOne({ _id: id, request, status: 'pending', createdAt: new Date(),
        updatedAt: new Date(), leaseUntil: new Date(0), uploadIds: [] }, { ignoreUndefined: true });
    } catch (error) {
      if (key && (error as { code?: number })?.code === 11000) return id;
      throw error;
    }
    return id;
  }

  async get(id: string): Promise<AsyncSearchRecord | undefined> {
    const saved = await this.manifests.findOne({ _id: id });
    if (!saved) return undefined;
    const record: AsyncSearchRecord = { status: saved.status, createdAt: saved.createdAt.getTime() };
    if (saved.status === 'failed') record.error = saved.error;
    if (saved.status === 'done') {
      if (!saved.fileId) throw new Error('Completed async search has no result file');
      const chunks: Buffer[] = [];
      for await (const chunk of this.bucket.openDownloadStream(saved.fileId)) chunks.push(Buffer.from(chunk));
      record.result = resultSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    }
    return record;
  }

  async claim(): Promise<AsyncSearchClaim | null> {
    const owner = randomUUID();
    const saved = await this.manifests.findOneAndUpdate(
      { status: 'pending', leaseUntil: { $lte: new Date() } },
      { $set: { owner, leaseUntil: new Date(Date.now() + LEASE_MS), updatedAt: new Date() } },
      { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
    return saved ? { id: saved._id, owner, request: saved.request } : null;
  }

  private owned(claim: AsyncSearchClaim) {
    return { _id: claim.id, owner: claim.owner, status: 'pending' as const, leaseUntil: { $gt: new Date() } };
  }

  async renew(claim: AsyncSearchClaim): Promise<boolean> {
    const result = await this.manifests.updateOne(this.owned(claim), { $set: { leaseUntil: new Date(Date.now() + LEASE_MS) } });
    return result.matchedCount === 1;
  }

  /** Recover an upload completed immediately before a restart, without rescraping. */
  async restore(claim: AsyncSearchClaim): Promise<boolean> {
    const saved = await this.manifests.findOne(this.owned(claim));
    if (!saved) throw new Error('Async search lease lost');
    if (!saved.fileId || !await this.db.collection(BUCKET + '.files').findOne({ _id: saved.fileId })) return false;
    await this.publish(claim, saved.fileId);
    return true;
  }

  async complete(claim: AsyncSearchClaim, result: AsyncSearchResult): Promise<void> {
    resultSchema.parse(result);
    const fileId = new ObjectId();
    // Record attempt IDs before writing chunks, including partial uploads on a crash.
    const saved = await this.manifests.updateOne(this.owned(claim),
      { $set: { fileId, updatedAt: new Date() }, $push: { uploadIds: fileId } });
    if (!saved.matchedCount) throw new Error('Async search lease lost');
    await pipeline(Readable.from([JSON.stringify(result)]),
      this.bucket.openUploadStreamWithId(fileId, claim.id + '.json', { metadata: { searchId: claim.id } }));
    await this.publish(claim, fileId);
  }

  private async publish(claim: AsyncSearchClaim, fileId: ObjectId): Promise<void> {
    const saved = await this.manifests.updateOne({ ...this.owned(claim), fileId },
      { $set: { status: 'done', updatedAt: new Date(), leaseUntil: new Date(0) }, $unset: { owner: '', error: '' } });
    if (!saved.matchedCount) throw new Error('Async search lease lost before result publication');
  }

  async fail(claim: AsyncSearchClaim, error: string): Promise<void> {
    const saved = await this.manifests.updateOne(this.owned(claim),
      { $set: { status: 'failed', error, updatedAt: new Date(), leaseUntil: new Date(0) }, $unset: { owner: '' } });
    if (!saved.matchedCount) throw new Error('Async search lease lost');
  }

  async acknowledge(id: string): Promise<'acknowledged' | 'missing' | 'conflict'> {
    // Commit acknowledgement first. A process restart retries cleanup from this durable tombstone.
    const saved = await this.manifests.findOneAndUpdate({ _id: id, status: { $in: ['done', 'acknowledged'] } },
      { $set: { status: 'acknowledged', cleanupPending: true, acknowledgedAt: new Date(), updatedAt: new Date() } },
      { returnDocument: 'after' });
    if (!saved) return await this.manifests.findOne({ _id: id }) ? 'conflict' : 'missing';
    await this.cleanup(saved);
    return 'acknowledged';
  }

  private async cleanup(saved: Manifest): Promise<void> {
    // Delete file metadata then chunks (including incomplete uploads with no .files entry).
    // Keep upload IDs in the tombstone so repeated ACKs can also clean late stale uploads.
    for (const fileId of saved.uploadIds) {
      await this.db.collection(BUCKET + '.files').deleteOne({ _id: fileId });
      await this.db.collection(BUCKET + '.chunks').deleteMany({ files_id: fileId });
    }
    await this.manifests.updateOne({ _id: saved._id, status: 'acknowledged' },
      { $set: { cleanupPending: false, updatedAt: new Date() }, $unset: { request: '', error: '' } });
  }

  async cleanupAcknowledged(): Promise<void> {
    // Recheck old ACK tombstones as well: a paused stale uploader can leave late chunks.
    const pending = await this.manifests.find({ status: 'acknowledged',
      $or: [{ cleanupPending: true }, { updatedAt: { $lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } }],
    }).limit(20).toArray();
    for (const saved of pending) await this.cleanup(saved);
  }
}

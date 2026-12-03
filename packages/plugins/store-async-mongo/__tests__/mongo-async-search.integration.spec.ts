import 'reflect-metadata';
import { createFakeDb } from './mongo-fixture';
jest.mock('mongodb', () => {
  const actual = jest.requireActual('mongodb');
  return { ...actual, GridFSBucket: require('./mongo-fixture').FakeGridFSBucket,
    MongoClient: jest.fn(() => { throw new Error('Real Mongo connections are forbidden in local tests'); }) };
});
import { Db } from 'mongodb';
import { ScraperInputDto } from '@ever-jobs/models';
import { MongoAsyncSearchStore } from '../src/mongo-async-search.store';

// Local-only storage contract tests. No real database creation, connection or deletion.
describe('Durable async searches (isolated driver fixture)', () => {
  let db: Db, store: MongoAsyncSearchStore;
  const request = { input: new ScraperInputDto({ siteType: [], searchTerm: 'test' }) };
  const result = { count: 1, jobs: [{ id: 'synthetic-job', description: 'synthetic test data' }] };
  const manifests = () => db.collection('EverJobsAsyncSearch');
  async function freshStore() { const next = new MongoAsyncSearchStore(); await next.initialize(db); return next; }
  async function createClaim() { const id = await store.create(request); const claim = (await store.claim())!; expect(claim.id).toBe(id); return claim; }

  beforeEach(async () => {
    db = createFakeDb() as unknown as Db;
    store = await freshStore();
  });

  it('a separate instance recovers a pending request after worker lease expiry', async () => {
    const claim = await createClaim();
    const other = await freshStore();
    expect(await other.claim()).toBeNull();
    await manifests().updateOne({ _id: claim.id as any }, { $set: { leaseUntil: new Date(0) } });
    const recovered = (await other.claim())!;
    expect(recovered.id).toBe(claim.id);
    expect(recovered.owner).not.toBe(claim.owner);
    expect(recovered.request.input.searchTerm).toBe('test');
  });

  it('completed results survive fresh clients and do not expire when unacknowledged', async () => {
    const claim = await createClaim();
    await store.complete(claim, result);
    await manifests().updateOne({ _id: claim.id as any }, { $set: { createdAt: new Date('2020-01-01') } });
    const other = await freshStore();
    expect((await other.get(claim.id))?.result).toEqual(result);
    await other.cleanupAcknowledged();
    expect((await other.get(claim.id))?.status).toBe('done');
    const indexes = await manifests().indexes();
    expect(indexes.some(index => index.expireAfterSeconds !== undefined)).toBe(false);
  });

  it('round-trips a large payload through the GridFS fixture', async () => {
    const claim = await createClaim();
    const large = { count: 1, jobs: [{ description: 'x'.repeat(17 * 1024 * 1024) }] };
    await store.complete(claim, large);
    const recovered = (await (await freshStore()).get(claim.id))!;
    expect((recovered.result!.jobs[0] as any).description.length).toBe(17 * 1024 * 1024);
    expect(await db.collection('everJobsAsyncResults.chunks').countDocuments()).toBeGreaterThan(1);
  });

  it('restores an uploaded result after the publication checkpoint fails', async () => {
    const claim = await createClaim();
    const internal = (store as any).manifests;
    const original = internal.updateOne.bind(internal);
    jest.spyOn(internal, 'updateOne').mockImplementation(async (filter: any, update: any) => {
      if (update.$set?.status === 'done') throw new Error('simulated restart before publication');
      return original(filter, update);
    });
    await expect(store.complete(claim, result)).rejects.toThrow('simulated restart');
    expect((await store.get(claim.id))?.status).toBe('pending');
    await manifests().updateOne({ _id: claim.id as any }, { $set: { leaseUntil: new Date(0) } });
    const other = await freshStore();
    const recovered = (await other.claim())!;
    expect(await other.restore(recovered)).toBe(true);
    expect((await other.get(claim.id))?.result).toEqual(result);
  });

  it('fences stale workers from renewal, writes and failure publication', async () => {
    const old = await createClaim();
    await manifests().updateOne({ _id: old.id as any }, { $set: { leaseUntil: new Date(0) } });
    const owner = (await store.claim())!;
    expect(await store.renew(old)).toBe(false);
    await expect(store.complete(old, result)).rejects.toThrow('lease lost');
    await expect(store.fail(old, 'stale failure')).rejects.toThrow('lease lost');
    await store.complete(owner, result);
    expect((await store.get(old.id))?.status).toBe('done');
  });

  it('ACK deletes file data, retains a tombstone and is idempotent', async () => {
    const claim = await createClaim();
    await store.complete(claim, result);
    expect(await store.acknowledge(claim.id)).toBe('acknowledged');
    expect(await db.collection('everJobsAsyncResults.files').countDocuments()).toBe(0);
    expect(await db.collection('everJobsAsyncResults.chunks').countDocuments()).toBe(0);
    expect((await store.get(claim.id))?.status).toBe('acknowledged');
    expect(await (await freshStore()).acknowledge(claim.id)).toBe('acknowledged');
    expect((await manifests().findOne({ _id: claim.id as any }))?.request).toBeUndefined();
  });

  it('never ACKs a pending/failed search and reports an unknown ID', async () => {
    const claim = await createClaim();
    expect(await store.acknowledge(claim.id)).toBe('conflict');
    await store.fail(claim, 'source failure');
    expect(await store.acknowledge(claim.id)).toBe('conflict');
    expect(await store.acknowledge('unknown')).toBe('missing');
    expect((await store.get(claim.id))?.error).toBe('source failure');
  });

  it('retries interrupted ACK cleanup after restart', async () => {
    const claim = await createClaim();
    await store.complete(claim, result);
    const cleanup = jest.spyOn(store as any, 'cleanup').mockRejectedValueOnce(new Error('cleanup interrupted'));
    await expect(store.acknowledge(claim.id)).rejects.toThrow('cleanup interrupted');
    cleanup.mockRestore();
    expect((await store.get(claim.id))?.status).toBe('acknowledged');
    await (await freshStore()).cleanupAcknowledged();
    expect(await db.collection('everJobsAsyncResults.chunks').countDocuments()).toBe(0);
    expect((await manifests().findOne({ _id: claim.id as any }))?.cleanupPending).toBe(false);
  });

  it('interrupted incomplete uploads are cleaned on eventual acknowledgement', async () => {
    const claim = await createClaim();
    const { ObjectId } = await import('mongodb');
    const partial = new ObjectId();
    await manifests().updateOne({ _id: claim.id as any }, { $set: { fileId: partial }, $push: { uploadIds: partial } } as any);
    await db.collection('everJobsAsyncResults.chunks').insertOne({ files_id: partial, n: 0, data: Buffer.from('partial') });
    expect(await store.restore(claim)).toBe(false);
    await store.complete(claim, result);
    await store.acknowledge(claim.id);
    expect(await db.collection('everJobsAsyncResults.chunks').countDocuments()).toBe(0);
  });

  it('ACK removes only the acknowledged search payload, preserving other results', async () => {
    const first = await createClaim();
    await store.complete(first, result);
    const second = await createClaim();
    await store.complete(second, { count: 1, jobs: [{ id: 'other-search-job' }] });
    await store.acknowledge(first.id);
    expect((await store.get(second.id))?.result?.jobs).toEqual([{ id: 'other-search-job' }]);
    expect(await db.collection('everJobsAsyncResults.files').countDocuments()).toBe(1);
    expect(await manifests().countDocuments()).toBe(2);
  });

  it('rechecks old ACK records to remove late chunks left by a stale uploader', async () => {
    const claim = await createClaim();
    await store.complete(claim, result);
    const saved = (await manifests().findOne({ _id: claim.id as any }))!;
    await store.acknowledge(claim.id);
    await db.collection('everJobsAsyncResults.chunks').insertOne({
      files_id: saved.fileId, n: 0, data: Buffer.from('late stale upload'),
    });
    await manifests().updateOne({ _id: claim.id as any }, { $set: { updatedAt: new Date(0) } });
    await (await freshStore()).cleanupAcknowledged();
    expect(await db.collection('everJobsAsyncResults.chunks').countDocuments()).toBe(0);
    expect((await store.get(claim.id))?.status).toBe('acknowledged');
  });


  it('omits undefined request fields when writing new searches, preserving explicit options', async () => {
    const internal = (store as any).manifests;
    const original = internal.insertOne.bind(internal);
    const { BSON } = jest.requireActual('mongodb');
    jest.spyOn(internal, 'insertOne').mockImplementation(async (document: any, options: any) => {
      const persisted = BSON.deserialize(BSON.serialize(document, {
        ignoreUndefined: options?.ignoreUndefined ?? false,
      }));
      return original(persisted);
    });
    const id = await store.create({
      input: new ScraperInputDto({ siteType: [], searchTerm: 'test', userAgent: undefined }),
      dedup: undefined, liveness: 'false', legitimacy: 'true',
    });
    const persisted = (await manifests().findOne({ _id: id as any }))!;
    expect(persisted.request).not.toHaveProperty('dedup');
    expect(persisted.request.input).not.toHaveProperty('userAgent');
    expect(persisted.request.liveness).toBe('false');
    expect(persisted.request.legitimacy).toBe('true');
  });

  // Spec 5034: the Ritwiz Backend lost 10 submits per cycle when the ingress
  // held them through a cold start past its 30 s timeout, then delivered them.
  it('an idempotency key is the id, and repeating it returns the original search', async () => {
    const key = 'ritwiz:search-1:attempt-1';
    expect(await store.create(request, key)).toBe(key);
    expect(await store.create(request, key)).toBe(key);
    expect(await manifests().countDocuments({})).toBe(1);
    const claim = (await store.claim())!;
    expect(claim.id).toBe(key);
    await store.complete(claim, result);
    // A late repeat after completion still points at the finished search.
    expect(await store.create(request, key)).toBe(key);
    expect((await store.get(key))!.status).toBe('done');
  });

  it('without a key every create is a new search', async () => {
    const a = await store.create(request);
    const b = await store.create(request);
    expect(a).not.toBe(b);
  });

});

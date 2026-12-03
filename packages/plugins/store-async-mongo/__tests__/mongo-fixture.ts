import { Readable, Writable } from 'node:stream';

// Isolated driver fixture: no sockets, MongoClient, credentials or real databases.
const clone = (v: any): any => {
  if (v instanceof Date) return new Date(v);
  if (Buffer.isBuffer(v)) return Buffer.from(v);
  if (v?.toHexString) return v; // ObjectIds are immutable in these tests.
  if (Array.isArray(v)) return v.map(clone);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]));
  return v;
};
const same = (a: any, b: any) => a?.toHexString && b?.toHexString ? a.toHexString() === b.toHexString() : a === b;
function matches(row: any, filter: any): boolean {
  return Object.entries(filter).every(([key, value]: [string, any]) => {
    if (key === '$or') return value.some((f: any) => matches(row, f));
    if (value && typeof value === 'object' && !(value instanceof Date) && !value.toHexString) {
      if ('$in' in value) return value.$in.some((v: any) => same(row[key], v));
      if ('$lte' in value) return row[key] <= value.$lte;
      if ('$gt' in value) return row[key] > value.$gt;
      if ('$lt' in value) return row[key] < value.$lt;
    }
    return same(row[key], value);
  });
}
function apply(row: any, update: any) {
  Object.assign(row, clone(update.$set || {}));
  for (const key of Object.keys(update.$unset || {})) delete row[key];
  for (const [key, value] of Object.entries(update.$push || {})) (row[key] ??= []).push(clone(value));
}
export function createFakeDb() {
  const collections = new Map<string, any[]>(), indexes = new Map<string, any[]>();
  return {
    collection(name: string) {
      if (!collections.has(name)) collections.set(name, []);
      const rows = collections.get(name)!;
      return {
        async createIndex(keys: any) { indexes.set(name, [...(indexes.get(name) || []), keys]); },
        async indexes() { return indexes.get(name) || []; },
        async insertOne(row: any) {
          // Like MongoDB: a second document with the same _id is a duplicate-key error.
          if (row._id !== undefined && rows.some(r => same(r._id, row._id))) throw Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
          rows.push(clone(row)); return {};
        },
        async findOne(filter: any) { const row = rows.find(r => matches(r, filter)); return row ? clone(row) : null; },
        async updateOne(filter: any, update: any) {
          const row = rows.find(r => matches(r, filter));
          if (!row) return { matchedCount: 0 };
          apply(row, update); return { matchedCount: 1 };
        },
        async findOneAndUpdate(filter: any, update: any) {
          const row = rows.find(r => matches(r, filter));
          if (!row) return null;
          apply(row, update); return clone(row);
        },
        async countDocuments(filter: any = {}) { return rows.filter(r => matches(r, filter)).length; },
        async deleteOne(filter: any) { const index = rows.findIndex(r => matches(r, filter)); if (index >= 0) rows.splice(index, 1); },
        async deleteMany(filter: any) {
          for (let index = rows.length - 1; index >= 0; index--) if (matches(rows[index], filter)) rows.splice(index, 1);
        },
        find(filter: any) {
          let selected = rows.filter(r => matches(r, filter));
          return { limit(n: number) { selected = selected.slice(0, n); return this; }, async toArray() { return clone(selected); } };
        },
      };
    },
  };
}
export class FakeGridFSBucket {
  constructor(private db: ReturnType<typeof createFakeDb>, private options: { bucketName: string }) {}
  openUploadStreamWithId(id: any, _name: string) {
    const parts: Buffer[] = [];
    const db = this.db, bucket = this.options.bucketName;
    return new Writable({
      write(chunk, _encoding, callback) { parts.push(Buffer.from(chunk)); callback(); },
      final(callback) {
        void (async () => {
          const body = Buffer.concat(parts), size = 255 * 1024;
          for (let offset = 0; offset < body.length; offset += size) {
            await db.collection(bucket + '.chunks').insertOne({ files_id: id, n: offset / size, data: body.subarray(offset, offset + size) });
          }
          await db.collection(bucket + '.files').insertOne({ _id: id, length: body.length });
        })().then(() => callback(), callback);
      },
    });
  }
  openDownloadStream(id: any) {
    const db = this.db, bucket = this.options.bucketName;
    return Readable.from((async function* () {
      const rows = await db.collection(bucket + '.chunks').find({ files_id: id }).toArray();
      for (const row of rows.sort((a: any, b: any) => a.n - b.n)) yield row.data;
    })());
  }
}

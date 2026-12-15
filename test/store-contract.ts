import { describe, expect, it, afterEach } from 'vitest';
import { normalizeBranch, normalizeProduct } from '../src/normalize/catalog.js';
import type { KiotVietBranch, KiotVietProduct, KiotVietStore, Resource } from '../src/types.js';
import { rawProduct } from './helpers/builders.js';

type Made = { store: KiotVietStore; rows: (resource: Resource, retailer: string) => Promise<unknown[]>; cleanup?: () => Promise<void> };

const prod = (over: Record<string, unknown> = {}, retailer = 'r1'): KiotVietProduct =>
  normalizeProduct(rawProduct({ modifiedDate: '2026-12-02T09:00:00.0000000', ...over }), { retailer });
const branch = (id: number, retailer = 'r1', over: Record<string, unknown> = {}): KiotVietBranch =>
  normalizeBranch({ id, branchName: `CN${id}`, modifiedDate: '2026-12-02T09:00:00.0000000', ...over }, { retailer });
const byId = <T extends { id: number }>(a: unknown[]): T[] => [...(a as T[])].sort((x, y) => x.id - y.id);

export function storeContract(name: string, make: () => Promise<Made>): void {
  describe(`KiotVietStore contract: ${name}`, () => {
    let m: Made;
    const setup = async (): Promise<Made> => (m = await make());
    afterEach(async () => {
      await m?.cleanup?.();
    });

    it('insert, update on same modifiedAt, skip stale', async () => {
      const { store, rows } = await setup();
      expect(await store.upsert('products', [prod()])).toEqual({ inserted: 1, updated: 0, skippedStale: 0 });
      expect(await store.upsert('products', [prod({ name: 'Moi' })])).toEqual({ inserted: 0, updated: 1, skippedStale: 0 });
      expect(await store.upsert('products', [prod({ name: 'Cu', modifiedDate: '2026-12-01T09:00:00.0000000' })])).toEqual({
        inserted: 0, updated: 0, skippedStale: 1,
      });
      const [p] = byId<KiotVietProduct>(await rows('products', 'r1'));
      expect(p?.name).toBe('Moi');
      expect(p?.modifiedAt?.getTime()).toBe(prod().modifiedAt?.getTime());
    });

    it('without modifiedAt on either side compares content hash', async () => {
      const { store } = await setup();
      const b = (name: string) => branch(7, 'r1', { branchName: name, modifiedDate: undefined, createdDate: undefined });
      expect((await store.upsert('branches', [b('A')])).inserted).toBe(1);
      expect(await store.upsert('branches', [b('A')])).toEqual({ inserted: 0, updated: 0, skippedStale: 1 });
      expect(await store.upsert('branches', [b('B')])).toEqual({ inserted: 0, updated: 1, skippedStale: 0 });
    });

    it('replaces inventories wholesale, but not when stale', async () => {
      const { store, rows } = await setup();
      const inv = (branchId: number, onHand: number) => ({ productId: 1001, branchId, branchName: 'x', cost: 1, onHand, reserved: 0 });
      await store.upsert('products', [prod({ inventories: [inv(5, 7), inv(6, 2)] })]);
      await store.upsert('products', [prod({ inventories: [inv(5, 9)] })]);
      let [p] = byId<KiotVietProduct>(await rows('products', 'r1'));
      expect(p?.inventories.map((i) => [i.branchId, i.onHand])).toEqual([[5, 9]]);
      const res = await store.upsert('products', [prod({ modifiedDate: '2026-12-01T00:00:00.0000000', inventories: [inv(8, 1)] })]);
      expect(res.skippedStale).toBe(1);
      [p] = byId<KiotVietProduct>(await rows('products', 'r1'));
      expect(p?.inventories.map((i) => [i.branchId, i.onHand])).toEqual([[5, 9]]);
    });

    it('markRemoved counts only existing, and upsert restores even with older modifiedAt', async () => {
      const { store, rows } = await setup();
      await store.upsert('products', [prod()]);
      const at = new Date('2026-12-10T00:00:00Z');
      expect(await store.markRemoved('products', 'r1', [1001, 2], at)).toBe(1);
      expect(await store.markRemoved('products', 'r1', [1001], at)).toBe(0);
      expect(byId<KiotVietProduct>(await rows('products', 'r1'))[0]?.isRemoved).toBe(true);
      const res = await store.upsert('products', [prod({ modifiedDate: '2026-11-01T00:00:00.0000000' })]);
      expect(res.updated).toBe(1);
      expect(byId<KiotVietProduct>(await rows('products', 'r1'))[0]?.isRemoved).toBe(false);
    });

    it('markMissingRemoved is retailer-scoped', async () => {
      const { store, rows } = await setup();
      await store.upsert('branches', [branch(1), branch(2), branch(3), branch(2, 'r2')]);
      expect(await store.markMissingRemoved('branches', 'r1', [1], new Date())).toBe(2);
      expect(await store.markMissingRemoved('branches', 'r1', [1], new Date())).toBe(0);
      expect(byId<KiotVietBranch>(await rows('branches', 'r1')).map((b) => b.isRemoved)).toEqual([false, true, true]);
      expect(byId<KiotVietBranch>(await rows('branches', 'r2')).map((b) => b.isRemoved)).toEqual([false]);
    });

    it('retailers are isolated for upsert and markRemoved', async () => {
      const { store, rows } = await setup();
      await store.upsert('branches', [branch(1, 'r1'), branch(1, 'r2')]);
      expect(await store.markRemoved('branches', 'r1', [1], new Date())).toBe(1);
      expect(byId<KiotVietBranch>(await rows('branches', 'r2'))[0]?.isRemoved).toBe(false);
    });

    it('sync state round trip', async () => {
      const { store } = await setup();
      expect(await store.getSyncState('r1', 'products')).toBeNull();
      const s = {
        retailer: 'r1', resource: 'products' as const, cursorAt: new Date('2026-12-05T01:02:03Z'), runsSinceFullScan: 3,
        lastRunAt: new Date('2026-12-05T01:03:00Z'), lastSuccessAt: null, lastError: 'boom',
      };
      await store.setSyncState(s);
      expect(await store.getSyncState('r1', 'products')).toEqual(s);
      expect(await store.getSyncState('r1', 'branches')).toBeNull();
      expect(await store.getSyncState('r2', 'products')).toBeNull();
    });

    it('withLock: nested same key -> null, other resource runs, throw releases', async () => {
      const { store } = await setup();
      const r = await store.withLock('r1', 'products', async () => ({
        inner: await store.withLock('r1', 'products', async () => 'x'),
        other: await store.withLock('r1', 'branches', async () => 'y'),
        otherRetailer: await store.withLock('r2', 'products', async () => 'z'),
      }));
      expect(r).toEqual({ inner: null, other: 'y', otherRetailer: 'z' });
      await expect(store.withLock('r1', 'products', async () => { throw new Error('x'); })).rejects.toThrow('x');
      expect(await store.withLock('r1', 'products', async () => 'again')).toBe('again');
    });
  });
}

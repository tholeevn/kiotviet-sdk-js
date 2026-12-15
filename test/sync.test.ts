import { describe, expect, it } from 'vitest';
import { createKiotVietClient, type KiotVietClient, type Page } from '../src/client.js';
import { KiotVietError } from '../src/errors.js';
import { createMemoryStore } from '../src/store/memory.js';
import { resetCursor, syncRetailer } from '../src/sync.js';
import type { KiotVietBranch, KiotVietProduct, Resource } from '../src/types.js';
import { fakeFetch, type FakeResponse } from './helpers/fake-fetch.js';
import { rawProduct } from './helpers/builders.js';

const TOKEN: FakeResponse = { json: { access_token: 'TKN', expires_in: 86400 } };
const R = 'shop1';
const T = new Date('2026-12-10T03:00:00Z');
const NOW = new Date('2026-12-15T03:00:00Z');

function real(responses: FakeResponse[]) {
  const f = fakeFetch([TOKEN, ...responses]);
  const client = createKiotVietClient({
    clientId: 'cid',
    clientSecret: 'secret-xyz',
    retailer: R,
    fetch: f.fetch,
    sleep: async () => {},
    maxRetries: 0,
  });
  const api = () => f.calls.slice(1).map((c) => new URL(c.url));
  return { client, api };
}

const rawPage = (ids: number[], total: number, extra: Record<string, unknown> = {}): FakeResponse => ({
  json: { total, pageSize: 100, data: ids.map((id) => rawProduct({ id, code: `SP${id}` })), ...extra },
});
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

function prod(id: number): KiotVietProduct {
  return {
    retailer: R, id, code: `SP${id}`, barcode: null, name: 'n', fullName: 'n', categoryId: null, categoryName: null,
    unit: null, masterProductId: null, masterUnitId: null, conversionValue: 1, attributes: [], hasVariants: false,
    allowsSale: true, isActive: true, productType: 'normal', basePrice: 1, taxRate: null, weight: null,
    inventories: [], createdAt: null, modifiedAt: null, isRemoved: false, raw: { id },
  };
}
function branch(id: number): KiotVietBranch {
  return { retailer: R, id, code: null, name: `b${id}`, address: null, phone: null, isRemoved: false, modifiedAt: null, raw: { id } };
}

async function* gen<T>(pages: Page<T>[]): AsyncGenerator<Page<T>> {
  for (const p of pages) yield p;
}
const pg = <T>(items: T[], total: number | null, o: Partial<Page<T>> = {}): Page<T> => ({
  items, failures: [], removedIds: [], total, ...o,
});

function stub(over: Partial<Record<Resource, Page<unknown>[]>> = {}) {
  const calls: Record<string, unknown[]> = {};
  const mk = (name: string, pages: Page<unknown>[]) => (q: unknown) => {
    (calls[name] ??= []).push(q);
    return gen(pages) as never;
  };
  const client = {
    retailer: R,
    iterateProducts: mk('products', over.products ?? []),
    iterateBranches: mk('branches', over.branches ?? []),
    iterateUsers: mk('users', over.users ?? []),
    iterateSaleChannels: mk('saleChannels', over.saleChannels ?? []),
    iterateBankAccounts: mk('bankAccounts', over.bankAccounts ?? []),
  } as unknown as KiotVietClient;
  return { client, calls };
}

describe('syncRetailer', () => {
  it('backfill lần đầu', async () => {
    const { client, api } = real([rawPage(range(1, 100), 150), rawPage(range(101, 150), 150)]);
    const store = createMemoryStore();
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    const p = rep.resources.products!;
    expect(p.mode).toBe('backfill');
    expect(p.inserted).toBe(150);
    expect(p.error).toBeUndefined();
    expect(api()).toHaveLength(2);
    for (const u of api()) expect(u.searchParams.has('lastModifiedFrom')).toBe(false);
    const st = await store.getSyncState(R, 'products');
    expect(st?.cursorAt).toEqual(NOW);
    expect(st?.runsSinceFullScan).toBe(0);
    expect(st?.lastError).toBeNull();
  });

  it('đối soát', async () => {
    const { client, api } = real([rawPage([1, 2], 2, { removedIds: [3] })]);
    const store = createMemoryStore();
    await store.upsert('products', [prod(3)]);
    await store.setSyncState({ retailer: R, resource: 'products', cursorAt: T, runsSinceFullScan: 4, lastRunAt: T, lastSuccessAt: T, lastError: null });
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    const p = rep.resources.products!;
    expect(p.mode).toBe('incremental');
    expect(p.removed).toBe(1);
    expect(store.rows('products', R).find((x) => x.id === 3)?.isRemoved).toBe(true);
    const u = api()[0]!;
    expect(u.searchParams.get('lastModifiedFrom')).toBe('2026-12-10T09:50:00'); // T - 10min, UTC+7
    expect(u.searchParams.get('includeRemoveIds')).toBe('true');
    expect((await store.getSyncState(R, 'products'))?.runsSinceFullScan).toBe(5);
  });

  it('quét toàn bộ định kỳ', async () => {
    const store = createMemoryStore();
    await store.upsert('products', [prod(9)]);
    await store.setSyncState({ retailer: R, resource: 'products', cursorAt: T, runsSinceFullScan: 1, lastRunAt: T, lastSuccessAt: T, lastError: null });
    const { client, calls } = stub({ products: [pg([prod(1), prod(2)], 2)] });
    const rep = await syncRetailer({ client, store, resources: ['products'], fullScanEvery: 2, now: () => NOW });
    expect(rep.resources.products!.mode).toBe('full');
    expect(rep.resources.products!.removed).toBe(1);
    expect(store.rows('products', R).find((x) => x.id === 9)?.isRemoved).toBe(true);
    expect((calls.products![0] as { modifiedSince?: Date }).modifiedSince).toBeUndefined();
    expect((await store.getSyncState(R, 'products'))?.runsSinceFullScan).toBe(0);
  });

  it('Review Focus #5: lỗi trang 3/5', async () => {
    const store = createMemoryStore();
    await store.upsert('products', [prod(999)]);
    const st0 = { retailer: R, resource: 'products' as const, cursorAt: T, runsSinceFullScan: 95, lastRunAt: T, lastSuccessAt: T, lastError: null };
    await store.setSyncState(st0);
    const { client, api } = real([
      rawPage(range(1, 100), 500),
      rawPage(range(101, 200), 500),
      { status: 500, json: { responseStatus: { message: 'boom' } } },
    ]);
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    const p = rep.resources.products!;
    expect(p.mode).toBe('full');
    expect(p.error).toBeTruthy();
    expect(p.incomplete).toBe(true);
    expect(p.removed).toBe(0);
    expect(store.rows('products', R).find((x) => x.id === 999)?.isRemoved).toBe(false);
    expect(store.rows('products', R)).toHaveLength(201);
    const st = await store.getSyncState(R, 'products');
    expect(st?.cursorAt).toEqual(T);
    expect(st?.runsSinceFullScan).toBe(95);
    expect(st?.lastSuccessAt).toEqual(T);
    expect(st?.lastError).toBeTruthy();
    expect(st?.lastRunAt).toEqual(NOW);
    expect(api()).toHaveLength(3);
  });

  it('thấy 140 < total 150 → incomplete, không đánh dấu xoá', async () => {
    const store = createMemoryStore();
    await store.upsert('products', [prod(999)]);
    const { client } = real([rawPage(range(1, 100), 150), rawPage(range(101, 140), 150), rawPage([], 150)]);
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    const p = rep.resources.products!;
    expect(p.incomplete).toBe(true);
    expect(p.removed).toBe(0);
    expect(p.error).toBeUndefined();
    expect(store.rows('products', R).find((x) => x.id === 999)?.isRemoved).toBe(false);
  });

  it('incremental: thấy ít hơn total của trang đầu → không dời cursor, incomplete, không lỗi', async () => {
    const store = createMemoryStore();
    await store.setSyncState({ retailer: R, resource: 'products', cursorAt: T, runsSinceFullScan: 0, lastRunAt: T, lastSuccessAt: T, lastError: null });
    const { client } = stub({ products: [pg([prod(1), prod(2)], 3)] });
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    const p = rep.resources.products!;
    expect(p.mode).toBe('incremental');
    expect(p.incomplete).toBe(true);
    expect(p.error).toBeUndefined();
    const st = await store.getSyncState(R, 'products');
    expect(st?.cursorAt).toEqual(T);
    expect(st?.runsSinceFullScan).toBe(1);
    expect(st?.lastRunAt).toEqual(NOW);
    expect(st?.lastError).toBeNull();
  });

  it('incremental: thấy đủ total → cursor dời bình thường', async () => {
    const store = createMemoryStore();
    await store.setSyncState({ retailer: R, resource: 'products', cursorAt: T, runsSinceFullScan: 0, lastRunAt: T, lastSuccessAt: T, lastError: null });
    const { client } = stub({ products: [pg([prod(1), prod(2)], 2)] });
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    expect(rep.resources.products!.incomplete).toBe(false);
    expect((await store.getSyncState(R, 'products'))?.cursorAt).toEqual(NOW);
  });

  it('full: total khác nhau giữa các trang → incomplete, không suy ra xoá', async () => {
    const store = createMemoryStore();
    await store.upsert('products', [prod(9)]);
    const { client } = stub({ products: [pg([prod(1), prod(2)], 2), pg([prod(3)], 3)] });
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    const p = rep.resources.products!;
    expect(p.mode).toBe('backfill');
    expect(p.incomplete).toBe(true);
    expect(p.removed).toBe(0);
    expect(store.rows('products', R).find((x) => x.id === 9)?.isRemoved).toBe(false);
  });

  it('id trùng giữa hai trang, một id bị bỏ sót → incomplete', async () => {
    const store = createMemoryStore();
    await store.upsert('products', [prod(1), prod(2), prod(3)]);
    const { client } = stub({ products: [pg([prod(1), prod(2)], 3), pg([prod(2)], 3)] });
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    const p = rep.resources.products!;
    expect(p.incomplete).toBe(true);
    expect(p.removed).toBe(0);
    expect(store.rows('products', R).every((x) => !x.isRemoved)).toBe(true);
    const st = await store.getSyncState(R, 'products');
    expect(st?.cursorAt).toEqual(NOW);
    expect(st?.runsSinceFullScan).toBe(0);
    expect(st?.lastSuccessAt).toEqual(NOW);
  });

  it('lỗi store ngoài vòng try không chặn resource khác', async () => {
    const store = createMemoryStore();
    const orig = store.getSyncState.bind(store);
    store.getSyncState = async (r, res) => {
      if (res === 'products') throw new Error('db gone');
      return orig(r, res);
    };
    const { client } = stub({ branches: [pg([branch(1)], 1)] });
    const rep = await syncRetailer({ client, store, resources: ['products', 'branches'], now: () => NOW });
    expect(rep.resources.products!.error).toContain('db gone');
    expect(rep.resources.branches!.inserted).toBe(1);
  });

  it('incremental: removedIds có trong items của trang thì không bị xoá', async () => {
    const store = createMemoryStore();
    await store.upsert('products', [prod(1), prod(3)]);
    await store.setSyncState({ retailer: R, resource: 'products', cursorAt: T, runsSinceFullScan: 0, lastRunAt: T, lastSuccessAt: T, lastError: null });
    const { client } = stub({ products: [pg([prod(1)], 1, { removedIds: [1, 3] })] });
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    expect(rep.resources.products!.removed).toBe(1);
    expect(store.rows('products', R).find((x) => x.id === 1)?.isRemoved).toBe(false);
  });

  it('cursorAt là thời điểm lấy trước khi kéo dữ liệu', async () => {
    let t = NOW.getTime();
    const store = createMemoryStore();
    const { client } = stub({ products: [pg([prod(1)], 1)] });
    await syncRetailer({ client, store, resources: ['products'], now: () => new Date((t += 1000)) });
    const st = await store.getSyncState(R, 'products');
    expect(st?.cursorAt?.getTime()).toBe(NOW.getTime() + 2000);
  });

  it('upsert hỏng hết → cursorAt không đổi', async () => {
    const store = createMemoryStore();
    await store.setSyncState({ retailer: R, resource: 'products', cursorAt: T, runsSinceFullScan: 3, lastRunAt: T, lastSuccessAt: T, lastError: null });
    store.upsert = (async () => {
      throw new Error('down');
    }) as never;
    const { client } = stub({ products: [pg([prod(1)], 1)] });
    await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    const st = await store.getSyncState(R, 'products');
    expect(st?.cursorAt).toEqual(T);
    expect(st?.runsSinceFullScan).toBe(3);
  });

  it('chế độ full: URL thật không có lastModifiedFrom/includeRemoveIds', async () => {
    const store = createMemoryStore();
    await store.setSyncState({ retailer: R, resource: 'products', cursorAt: T, runsSinceFullScan: 95, lastRunAt: T, lastSuccessAt: T, lastError: null });
    const { client, api } = real([rawPage([1], 1)]);
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    expect(rep.resources.products!.mode).toBe('full');
    const u = api()[0]!;
    expect(u.searchParams.has('lastModifiedFrom')).toBe(false);
    expect(u.searchParams.has('includeRemoveIds')).toBe(false);
  });

  it('total 0 và không có bản ghi → không markMissingRemoved', async () => {
    const store = createMemoryStore();
    await store.upsert('products', [prod(999)]);
    let called = 0;
    const orig = store.markMissingRemoved.bind(store);
    store.markMissingRemoved = async (...a) => (called++, orig(...a));
    const { client } = real([rawPage([], 0)]);
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    expect(called).toBe(0);
    expect(rep.resources.products!.incomplete).toBe(true);
    expect(store.rows('products', R)[0]?.isRemoved).toBe(false);
  });

  it('total không phải số → incomplete', async () => {
    const store = createMemoryStore();
    await store.upsert('products', [prod(999)]);
    const { client } = stub({ products: [pg([prod(1)], null)] });
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    expect(rep.resources.products!.incomplete).toBe(true);
    expect(rep.resources.products!.removed).toBe(0);
  });

  it('danh mục nhỏ', async () => {
    const store = createMemoryStore();
    await store.upsert('branches', [branch(1), branch(2), branch(3)]);
    const { client } = stub({ branches: [pg([branch(1), branch(2)], 2)] });
    const rep = await syncRetailer({ client, store, resources: ['branches'], now: () => NOW });
    expect(rep.resources.branches!.mode).toBe('full');
    expect(rep.resources.branches!.removed).toBe(1);
  });

  it('lỗi chuẩn hoá', async () => {
    const { client } = real([
      { json: { total: 2, pageSize: 100, data: [rawProduct({ id: 1 }), rawProduct({ id: 2, code: undefined })] } },
    ]);
    const store = createMemoryStore();
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    const p = rep.resources.products!;
    expect(p.failed).toBe(1);
    expect(p.failures[0]!.reason).toBeTruthy();
    expect(p.error).toBeUndefined();
    expect(p.fetched).toBe(1);
  });

  it('sản phẩm lỗi chuẩn hoá nhưng còn trong API không bị đánh dấu xoá', async () => {
    const store = createMemoryStore();
    await store.upsert('products', [prod(1), prod(2)]);
    const { client } = stub({
      products: [pg([prod(1)], 2, { failures: [{ id: 2, reason: 'missing code' }] })],
    });
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    expect(rep.resources.products!.removed).toBe(0);
    expect(rep.resources.products!.incomplete).toBe(false);
    expect(store.rows('products', R).every((x) => !x.isRemoved)).toBe(true);
  });

  it('lỗi không rõ id → incomplete', async () => {
    const store = createMemoryStore();
    await store.upsert('products', [prod(5)]);
    const { client } = stub({ products: [pg([prod(1)], 2, { failures: [{ id: null, reason: 'x' }] })] });
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    expect(rep.resources.products!.incomplete).toBe(true);
    expect(rep.resources.products!.removed).toBe(0);
  });

  it('khoá bận', async () => {
    const store = createMemoryStore();
    const { client } = stub({ products: [pg([prod(1)], 1)], branches: [pg([branch(1)], 1)] });
    let rep!: Awaited<ReturnType<typeof syncRetailer>>;
    await store.withLock(R, 'products', async () => {
      rep = await syncRetailer({ client, store, resources: ['products', 'branches'], now: () => NOW });
    });
    expect(rep.resources.products!.skippedLocked).toBe(true);
    expect(rep.resources.branches!.inserted).toBe(1);
  });

  it('lỗi resource không chặn resource khác', async () => {
    const f = fakeFetch([TOKEN, { status: 500, json: {} }, rawPage([1], 1)]);
    // branches fails first (sequential order: branches then products)
    const client = createKiotVietClient({
      clientId: 'cid', clientSecret: 'secret-xyz', retailer: R, fetch: f.fetch, sleep: async () => {}, maxRetries: 0,
    });
    const store = createMemoryStore();
    const rep = await syncRetailer({ client, store, resources: ['branches', 'products'], now: () => NOW });
    expect(rep.resources.branches!.error).toBeTruthy();
    expect(rep.resources.products!.inserted).toBe(1);
    expect((await store.getSyncState(R, 'branches'))?.lastError).toBeTruthy();
  });

  it('lỗi upsert cả lô → thử từng bản; hỏng hết → lỗi resource', async () => {
    const store = createMemoryStore();
    const orig = store.upsert.bind(store);
    store.upsert = (async (r: Resource, rows: { id: number }[]) => {
      if (rows.some((x) => x.id === 2)) throw new Error('bad row');
      return orig(r as 'products', rows as never);
    }) as never;
    const { client } = stub({ products: [pg([prod(1), prod(2), prod(3)], 3)] });
    const rep = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    const p = rep.resources.products!;
    expect(p.inserted).toBe(2);
    expect(p.failed).toBe(1);
    expect(p.failures[0]!.id).toBe(2);
    expect(p.error).toBeUndefined();
    expect(p.removed).toBe(0);

    store.upsert = (async () => {
      throw new Error('db down');
    }) as never;
    const rep2 = await syncRetailer({ client, store, resources: ['products'], now: () => NOW });
    expect(rep2.resources.products!.error).toContain('db down');
  });

  it('abort giữa chừng và trước khi bắt đầu', async () => {
    const ac = new AbortController();
    const store = createMemoryStore();
    const client = {
      retailer: R,
      iterateProducts: () =>
        (async function* () {
          ac.abort();
          throw new KiotVietError('aborted', { kind: 'network' });
          yield undefined as never;
        })(),
      iterateBranches: () => {
        throw new Error('must not run');
      },
    } as unknown as KiotVietClient;
    const rep = await syncRetailer({ client, store, resources: ['products', 'branches'], signal: ac.signal, now: () => NOW });
    expect(rep.resources.products!.error).toBeTruthy();
    expect(rep.resources.branches!.error).toBe('aborted');
    expect(await store.getSyncState(R, 'products')).toMatchObject({ cursorAt: null });
  });

  it('tham số sai', async () => {
    const { client } = stub();
    const store = createMemoryStore();
    for (const o of [{ fullScanEvery: 0 }, { overlapMs: -1 }, { resources: ['x' as Resource] }]) {
      await expect(syncRetailer({ client, store, ...o })).rejects.toMatchObject({ kind: 'validation' });
    }
  });

  it('resetCursor', async () => {
    const store = createMemoryStore();
    await resetCursor(store, R, 'products', T);
    expect((await store.getSyncState(R, 'products'))?.cursorAt).toEqual(T);
    await resetCursor(store, R, 'products', null);
    expect((await store.getSyncState(R, 'products'))?.cursorAt).toBeNull();
  });
});

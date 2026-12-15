import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresStore, kiotvietMigrations } from '../src/postgres/index.js';
import type { PgPoolLike } from '../src/postgres/index.js';
import { normalizeBranch, normalizeProduct } from '../src/normalize/catalog.js';
import type { KiotVietBranch, KiotVietProduct, Resource } from '../src/types.js';
import { rawProduct } from './helpers/builders.js';
import { storeContract } from './store-contract.js';

const url = process.env.KIOTVIET_TEST_DATABASE_URL;
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

describe.skipIf(!url)('postgres store (integration)', () => {
  const schema = `kv_test_${Date.now()}`;
  let pool: any;
  let admin: any;

  beforeAll(async () => {
    const { Pool } = createRequire(import.meta.url)('pg') as typeof import('pg');
    admin = new Pool({ connectionString: url, max: 2 });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const c = await admin.connect();
    try {
      await c.query(`SET search_path TO "${schema}"`);
      for (const m of kiotvietMigrations) await c.query(m.up);
    } finally {
      c.release();
    }
    pool = new Pool({ connectionString: url, max: 10 });
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin?.end();
  });

  const T = (t: string) => `"${schema}".${t}`;
  const reset = () =>
    admin.query(
      ['kiotviet_products', 'kiotviet_branches', 'kiotviet_users', 'kiotviet_sale_channels', 'kiotviet_bank_accounts', 'kiotviet_sync_state']
        .map((t) => `TRUNCATE ${T(t)} CASCADE`)
        .join(';'),
    );

  async function rows(resource: Resource, retailer: string): Promise<unknown[]> {
    const table = {
      products: 'kiotviet_products', branches: 'kiotviet_branches', users: 'kiotviet_users',
      saleChannels: 'kiotviet_sale_channels', bankAccounts: 'kiotviet_bank_accounts',
    }[resource];
    const { rows: rs } = await pool.query(`SELECT * FROM ${T(table)} WHERE retailer = $1 ORDER BY id`, [retailer]);
    const out: unknown[] = [];
    for (const r of rs) {
      const base = { retailer: r.retailer, id: Number(r.id), isRemoved: r.is_removed, raw: r.raw };
      if (resource === 'products') {
        const inv = await pool.query(`SELECT * FROM ${T('kiotviet_product_inventories')} WHERE retailer = $1 AND product_id = $2 ORDER BY branch_id`, [retailer, r.id]);
        out.push({
          ...base, code: r.code, barcode: r.barcode, name: r.name, fullName: r.full_name, categoryId: num(r.category_id),
          categoryName: r.category_name, unit: r.unit, masterProductId: num(r.master_product_id), masterUnitId: num(r.master_unit_id),
          conversionValue: Number(r.conversion_value), attributes: r.attributes, hasVariants: r.has_variants, allowsSale: r.allows_sale,
          isActive: r.is_active, productType: r.product_type, basePrice: Number(r.base_price), taxRate: num(r.tax_rate), weight: num(r.weight),
          createdAt: r.created_at, modifiedAt: r.modified_at,
          inventories: inv.rows.map((i: any) => ({ branchId: Number(i.branch_id), onHand: Number(i.on_hand), reserved: Number(i.reserved), cost: num(i.cost) })),
        });
      } else if (resource === 'branches') {
        out.push({ ...base, code: r.code, name: r.name, address: r.address, phone: r.phone, modifiedAt: r.modified_at });
      } else out.push(base);
    }
    return out;
  }

  storeContract('postgres', async () => {
    await reset();
    return { store: createPostgresStore(pool, { schema }), rows };
  });

  it('writes strings containing NUL (stripped)', async () => {
    await reset();
    const store = createPostgresStore(pool, { schema });
    const p: KiotVietProduct = normalizeProduct(rawProduct({ name: 'A\u0000B', modifiedDate: '2026-12-02T09:00:00.0000000' }), { retailer: 'r1' });
    await store.upsert('products', [p]);
    const [r] = (await rows('products', 'r1')) as KiotVietProduct[];
    expect(r?.name).toBe('AB');
    expect(JSON.stringify(r?.raw)).not.toContain('\\u0000');
  });

  it('productType null round-trips as NULL', async () => {
    await reset();
    const store = createPostgresStore(pool, { schema });
    const p = { ...normalizeProduct(rawProduct({}), { retailer: 'r1' }), productType: null };
    await store.upsert('products', [p]);
    const { rows: rs } = await pool.query(`SELECT product_type FROM ${T('kiotviet_products')}`);
    expect(rs[0].product_type).toBeNull();
  });

  it('two stores on different connections: second withLock returns null', async () => {
    const a = createPostgresStore(pool, { schema });
    const b = createPostgresStore(pool, { schema });
    let release!: () => void;
    let enter!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const entered = new Promise<void>((r) => (enter = r));
    const outer = a.withLock('r1', 'products', async () => { enter(); await gate; });
    await entered;
    expect(await b.withLock('r1', 'products', async () => 1)).toBeNull();
    release();
    await outer;
    expect(await b.withLock('r1', 'products', async () => 1)).toBe(1);
  });

  it('rejects invalid schema names', () => {
    for (const bad of ['Bad', 'a-b', '1a', 'a"b', '', 'x'.repeat(64)])
      expect(() => createPostgresStore(pool, { schema: bad })).toThrow();
  });

  it('branch row type sanity', async () => {
    await reset();
    const store = createPostgresStore(pool, { schema });
    const b: KiotVietBranch = normalizeBranch({ id: 3, branchName: 'X' }, { retailer: 'r1' });
    await store.upsert('branches', [b]);
    expect(((await rows('branches', 'r1')) as KiotVietBranch[])[0]?.id).toBe(3);
  });
});

describe.skipIf(!url)('kiotvietMigrations (integration)', () => {
  it('up in order then down in reverse leaves no kiotviet_ tables; up again succeeds', async () => {
    const { Pool } = createRequire(import.meta.url)('pg') as typeof import('pg');
    const admin = new Pool({ connectionString: url, max: 1 });
    const schema = `kv_mig_${Date.now()}`;
    const c = await admin.connect();
    const tables = async () =>
      (
        await c.query(
          `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name LIKE 'kiotviet\\_%' ORDER BY 1`,
          [schema],
        )
      ).rows.map((r: { table_name: string }) => r.table_name);
    try {
      await c.query(`CREATE SCHEMA "${schema}"`);
      await c.query(`SET search_path TO "${schema}"`);
      for (const m of kiotvietMigrations) await c.query(m.up);
      expect((await tables()).length).toBe(7);
      for (const m of [...kiotvietMigrations].reverse()) await c.query(m.down);
      expect(await tables()).toEqual([]);
      for (const m of kiotvietMigrations) await c.query(m.up);
      expect((await tables()).length).toBe(7);
    } finally {
      await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      c.release();
      await admin.end();
    }
  });
});

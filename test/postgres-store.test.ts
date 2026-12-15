import { describe, expect, it } from 'vitest';
import { createPostgresStore, type PgPoolLike } from '../src/postgres/index.js';
import { lockKey } from '../src/postgres/store.js';
import { normalizeBranch, normalizeProduct } from '../src/normalize/catalog.js';
import { rawProduct } from './helpers/builders.js';

type Call = { text: string; values: unknown[] | undefined };
type Handler = (text: string, values: unknown[] | undefined, n: number) => { rows?: any[]; rowCount?: number } | Error | undefined;

function fake(handler: Handler = () => undefined) {
  const calls: Call[] = [];
  const released: unknown[] = [];
  let connects = 0;
  const run = async (text: string, values?: unknown[]) => {
    calls.push({ text, values });
    const r = handler(text, values, calls.length);
    if (r instanceof Error) throw r;
    return { rows: r?.rows ?? [], rowCount: r?.rowCount ?? r?.rows?.length ?? 0 };
  };
  const pool: PgPoolLike = {
    query: run,
    async connect() {
      connects++;
      return { query: run, release: (e?: unknown) => void released.push(e) };
    },
  };
  return { pool, calls, released, connects: () => connects };
}

const branch = (id: number, over: Record<string, unknown> = {}) =>
  normalizeBranch({ id, branchName: `CN${id}`, modifiedDate: '2026-12-02T09:00:00.0000000', ...over }, { retailer: 'r1' });

describe('createPostgresStore (no database)', () => {
  it('rejects invalid schema names', () => {
    const { pool } = fake();
    for (const bad of ['Bad', 'a-b', '1a', 'a"b', '', 'x'.repeat(64)]) expect(() => createPostgresStore(pool, { schema: bad })).toThrow();
    expect(() => createPostgresStore(pool, { schema: 'ok_1' })).not.toThrow();
  });

  it('rolls back and releases clean when fn fails', async () => {
    const f = fake((t) => (t.startsWith('INSERT') ? new Error('boom') : undefined));
    await expect(createPostgresStore(f.pool).upsert('branches', [branch(1)])).rejects.toThrow('boom');
    expect(f.calls.map((c) => c.text.split(' ')[0])).toEqual(['BEGIN', 'INSERT', 'ROLLBACK']);
    expect(f.released).toEqual([undefined]);
  });

  it('destroys the connection when ROLLBACK fails', async () => {
    const rb = new Error('rb');
    const f = fake((t) => (t.startsWith('INSERT') ? new Error('boom') : t === 'ROLLBACK' ? rb : undefined));
    await expect(createPostgresStore(f.pool).upsert('branches', [branch(1)])).rejects.toThrow('boom');
    expect(f.released).toEqual([rb]);
  });

  describe('withLock', () => {
    it('returns null and releases clean when the lock is held', async () => {
      const f = fake(() => ({ rows: [{ ok: false }] }));
      expect(await createPostgresStore(f.pool).withLock('r1', 'products', async () => 1)).toBeNull();
      expect(f.released).toEqual([undefined]);
    });
    it('destroys the connection when unlock returns false', async () => {
      const f = fake(() => ({ rows: [{ ok: true }] }));
      const f2 = fake((t) => ({ rows: [{ ok: !t.includes('unlock') }] }));
      expect(await createPostgresStore(f.pool).withLock('r1', 'products', async () => 1)).toBe(1);
      expect(f.released).toEqual([undefined]);
      expect(await createPostgresStore(f2.pool).withLock('r1', 'products', async () => 2)).toBe(2);
      expect(f2.released[0]).toBeInstanceOf(Error);
    });
    it('destroys the connection when unlock throws, and still returns fn result', async () => {
      const e = new Error('gone');
      const f = fake((t) => (t.includes('unlock') ? e : { rows: [{ ok: true }] }));
      expect(await createPostgresStore(f.pool).withLock('r1', 'products', async () => 5)).toBe(5);
      expect(f.released).toEqual([e]);
    });
    it('destroys the connection when acquiring throws', async () => {
      const e = new Error('nolock');
      const f = fake(() => e);
      await expect(createPostgresStore(f.pool).withLock('r1', 'products', async () => 1)).rejects.toThrow('nolock');
      expect(f.released).toEqual([e]);
    });
    it('unlocks and releases when fn throws', async () => {
      const f = fake(() => ({ rows: [{ ok: true }] }));
      await expect(createPostgresStore(f.pool).withLock('r1', 'products', async () => { throw new Error('x'); })).rejects.toThrow('x');
      expect(f.calls.some((c) => c.text.includes('pg_advisory_unlock'))).toBe(true);
      expect(f.released).toEqual([undefined]);
    });
  });

  it('lockKey is stable and distinct across (schema, retailer, resource)', () => {
    const k = lockKey('public', 'r1', 'products');
    expect(lockKey('public', 'r1', 'products')).toBe(k);
    expect(BigInt(k)).toBeLessThanOrEqual(2n ** 63n - 1n);
    const others = [lockKey('s2', 'r1', 'products'), lockKey('public', 'r2', 'products'), lockKey('public', 'r1', 'branches'), lockKey('public', 'r1pro', 'ducts')];
    expect(new Set([k, ...others]).size).toBe(5);
  });

  it('missing schema and "public" share a lock key', async () => {
    const a = fake(() => ({ rows: [{ ok: true }] }));
    const b = fake(() => ({ rows: [{ ok: true }] }));
    await createPostgresStore(a.pool).withLock('r1', 'products', async () => 0);
    await createPostgresStore(b.pool, { schema: 'public' }).withLock('r1', 'products', async () => 0);
    expect(a.calls[0]?.values).toEqual(b.calls[0]?.values);
  });

  it('strips NUL and lone surrogates in nested arrays, keys and values; no row value reaches SQL text', async () => {
    const f = fake((t) => (t.startsWith('INSERT') ? { rows: [{ ok: 1 }], rowCount: 1 } : undefined));
    const sentinel = 'SENTINEL_VALUE_9f3';
    const b = branch(1, { branchName: `${sentinel}\u0000x\uD800y` });
    b.raw = { 'k\u0000ey': [['a\u0000b', { 'n\u0000': 'v\uDC00' }]], name: sentinel };
    await createPostgresStore(f.pool, { schema: 'kv' }).upsert('branches', [b]);
    const ins = f.calls.find((c) => c.text.startsWith('INSERT'))!;
    const flat = JSON.stringify(ins.values);
    expect(flat).not.toContain('\\u0000');
    expect(flat).not.toMatch(/\\ud800|\\udc00/i);
    expect(ins.values).toContain(`${sentinel}x�y`);
    const rawParam = ins.values!.find((v) => typeof v === 'string' && v.startsWith('{"k'));
    expect(JSON.parse(rawParam as string)).toEqual({ key: [['ab', { n: 'v�' }]], name: sentinel });
    for (const c of f.calls) expect(c.text).not.toContain(sentinel);
    expect(ins.text).toContain('"kv".kiotviet_branches');
  });

  it('stale protection works when the pool returns timestamptz as strings', async () => {
    const f = fake((t) => {
      if (t.startsWith('INSERT')) return { rows: [], rowCount: 0 };
      if (t.startsWith('SELECT is_removed')) return { rows: [{ is_removed: false, content_hash: 'other', modified_at: '2026-12-03T09:00:00.000Z' }] };
      return undefined;
    });
    const res = await createPostgresStore(f.pool).upsert('branches', [branch(1)]);
    expect(res).toEqual({ inserted: 0, updated: 0, skippedStale: 1 });
    expect(f.calls.some((c) => c.text.startsWith('UPDATE'))).toBe(false);
  });

  it('throws on an unparsable stored timestamp', async () => {
    const f = fake((t) => {
      if (t.startsWith('INSERT')) return { rows: [], rowCount: 0 };
      if (t.startsWith('SELECT is_removed')) return { rows: [{ is_removed: false, content_hash: 'h', modified_at: 'garbage' }] };
      return undefined;
    });
    await expect(createPostgresStore(f.pool).upsert('branches', [branch(1)])).rejects.toThrow();
  });

  it('getSyncState returns Dates even when the pool returns strings', async () => {
    const f = fake(() => ({
      rows: [{ cursor_at: '2026-12-05T01:02:03.000Z', last_run_at: null, last_success_at: '2026-12-05T01:03:00.000Z', last_error: null, runs_since_full_scan: '3' }],
    }));
    const s = await createPostgresStore(f.pool).getSyncState('r1', 'products');
    expect(s?.cursorAt).toEqual(new Date('2026-12-05T01:02:03Z'));
    expect(s?.lastSuccessAt).toBeInstanceOf(Date);
    expect(s?.lastRunAt).toBeNull();
    expect(s?.runsSinceFullScan).toBe(3);
  });

  it('processes a batch in (retailer, id) order', async () => {
    const f = fake((t) => (t.startsWith('INSERT') ? { rows: [{ ok: 1 }], rowCount: 1 } : undefined));
    await createPostgresStore(f.pool).upsert('branches', [branch(3), branch(1), branch(2)]);
    expect(f.calls.filter((c) => c.text.startsWith('INSERT')).map((c) => c.values?.[1])).toEqual([1, 2, 3]);
  });

  it('inventory comparison dedupes by branchId, last wins', async () => {
    const inv = (onHand: number) => ({ productId: 1001, branchId: 5, branchName: 'x', cost: 1, onHand, reserved: 0 });
    const p = normalizeProduct(rawProduct({ modifiedDate: undefined, createdDate: undefined, inventories: [inv(1), inv(7)] }), { retailer: 'r1' });
    const stored = (t: string) => {
      if (t.startsWith('INSERT INTO') && t.includes('kiotviet_products')) return { rows: [], rowCount: 0 };
      if (t.startsWith('SELECT is_removed')) return { rows: [{ is_removed: false, content_hash: 'PLACEHOLDER', modified_at: null }] };
      if (t.startsWith('SELECT branch_id')) return { rows: [{ branch_id: '5', on_hand: '7', reserved: '0', cost: '1' }] };
      return undefined;
    };
    const { contentHash } = await import('../src/normalize/common.js');
    const hash = contentHash(p.raw, ['inventories', 'modifiedDate']);
    const f = fake((t, v, n) => {
      const r = stored(t) as any;
      if (r?.rows?.[0]?.content_hash === 'PLACEHOLDER') r.rows[0].content_hash = hash;
      return r;
    });
    const res = await createPostgresStore(f.pool).upsert('products', [p]);
    expect(res.skippedStale).toBe(1);
  });
});

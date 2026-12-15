import { createHash } from 'node:crypto';
import { contentHash } from '../normalize/common.js';
import { KiotVietError } from '../errors.js';
import type { KiotVietStore, Resource, ResourceRecord, SyncState, UpsertResult } from '../types.js';

type Queryable = { query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }> };
/** Structural subset of `pg.Pool`; the package has no runtime dependency on `pg`. */
export type PgPoolLike = Queryable & {
  connect(): Promise<Queryable & { release(err?: unknown): void }>;
};

type Query = Queryable['query'];
/** [column, value getter, is jsonb]. Values are always bound as parameters. */
type Col = readonly [string, (r: any) => unknown, 'jsonb'?];

const SCHEMA_RE = /^[a-z_][a-z0-9_]{0,62}$/;

const OMIT: Record<Resource, string[]> = {
  products: ['inventories', 'modifiedDate'],
  branches: ['modifiedDate'],
  users: ['modifiedDate'],
  saleChannels: ['modifiedDate'],
  bankAccounts: ['modifiedDate'],
};

const TABLE: Record<Resource, string> = {
  products: 'kiotviet_products',
  branches: 'kiotviet_branches',
  users: 'kiotviet_users',
  saleChannels: 'kiotviet_sale_channels',
  bankAccounts: 'kiotviet_bank_accounts',
};

const isPlain = (v: object): boolean => {
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
};

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Postgres rejects U+0000 in text and jsonb. Strips it (and replaces lone surrogates with U+FFFD) in strings, array elements and plain-object keys/values. */
function stripNul(v: unknown): unknown {
  if (typeof v === 'string') return v.replaceAll('\u0000', '').replace(LONE_SURROGATE, '\uFFFD');
  if (Array.isArray(v)) return v.map(stripNul);
  if (v !== null && typeof v === 'object' && isPlain(v)) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [stripNul(k), stripNul(x)]));
  }
  return v;
}
const json = (v: unknown): string => JSON.stringify(stripNul(v)) ?? 'null';

const COMMON_TAIL: Col[] = [
  ['content_hash', (r) => r.__hash],
  ['raw', (r) => json(r.raw), 'jsonb'],
];
const COLS: Record<Resource, Col[]> = {
  products: [
    ['retailer', (r) => r.retailer],
    ['id', (r) => r.id],
    ['code', (r) => r.code],
    ['barcode', (r) => r.barcode],
    ['name', (r) => r.name],
    ['full_name', (r) => r.fullName],
    ['category_id', (r) => r.categoryId],
    ['category_name', (r) => r.categoryName],
    ['unit', (r) => r.unit],
    ['master_product_id', (r) => r.masterProductId],
    ['master_unit_id', (r) => r.masterUnitId],
    ['conversion_value', (r) => r.conversionValue],
    ['attributes', (r) => json(r.attributes), 'jsonb'],
    ['has_variants', (r) => r.hasVariants],
    ['allows_sale', (r) => r.allowsSale],
    ['is_active', (r) => r.isActive],
    ['product_type', (r) => r.productType],
    ['base_price', (r) => r.basePrice],
    ['tax_rate', (r) => r.taxRate],
    ['weight', (r) => r.weight],
    ['created_at', (r) => r.createdAt],
    ['modified_at', (r) => r.modifiedAt],
    ...COMMON_TAIL,
  ],
  branches: [
    ['retailer', (r) => r.retailer],
    ['id', (r) => r.id],
    ['code', (r) => r.code],
    ['name', (r) => r.name],
    ['address', (r) => r.address],
    ['phone', (r) => r.phone],
    ['modified_at', (r) => r.modifiedAt],
    ...COMMON_TAIL,
  ],
  users: [
    ['retailer', (r) => r.retailer],
    ['id', (r) => r.id],
    ['user_name', (r) => r.userName],
    ['name', (r) => r.name],
    ['phone', (r) => r.phone],
    ...COMMON_TAIL,
  ],
  saleChannels: [
    ['retailer', (r) => r.retailer],
    ['id', (r) => r.id],
    ['name', (r) => r.name],
    ['is_active', (r) => r.isActive],
    ...COMMON_TAIL,
  ],
  bankAccounts: [
    ['retailer', (r) => r.retailer],
    ['id', (r) => r.id],
    ['bank_name', (r) => r.bankName],
    ['account_number', (r) => r.accountNumber],
    ['description', (r) => r.description],
    ['modified_at', (r) => r.modifiedAt],
    ...COMMON_TAIL,
  ],
};

const INV_COLS = ['retailer', 'product_id', 'branch_id', 'on_hand', 'reserved', 'cost'] as const;

type Inv = { branchId: number; onHand: number; reserved: number; cost: number | null };
const invKey = (inv: Inv[]): string =>
  JSON.stringify([...new Map(inv.map((i) => [i.branchId, i])).values()].sort((a, b) => a.branchId - b.branchId).map((i) => [i.branchId, i.onHand, i.reserved, i.cost]));

const toNum = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new KiotVietError('bigint value is not a safe integer', { kind: 'unknown' });
  return n;
};
const toFloat = (v: unknown): number => Number(v);

/** Reads a timestamptz independent of the host pool's type parsers: Date or ISO string; throws when unparsable. */
const toDate = (v: unknown): Date | null => {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : typeof v === 'string' || typeof v === 'number' ? new Date(v) : new Date(NaN);
  if (Number.isNaN(d.getTime())) throw new KiotVietError('unparsable timestamp from database', { kind: 'unknown' });
  return d;
};
const validDate = (v: unknown): Date | null => (v instanceof Date && !Number.isNaN(v.getTime()) ? v : null);

/** Stable signed 64-bit key from (schema, retailer, resource). */
export function lockKey(schema: string, retailer: string, resource: string): string {
  const d = createHash('sha256').update(JSON.stringify(['kiotviet', schema, retailer, resource])).digest();
  return d.readBigInt64BE(0).toString();
}

export function createPostgresStore(pool: PgPoolLike, o: { schema?: string } = {}): KiotVietStore {
  const { schema } = o;
  if (schema !== undefined && !SCHEMA_RE.test(schema)) {
    throw new KiotVietError(`invalid schema name: must match ${SCHEMA_RE}`, { kind: 'validation' });
  }
  const t = (name: string): string => (schema === undefined ? name : `"${schema}".${name}`);
  const T = {
    inv: t('kiotviet_product_inventories'),
    sync: t('kiotviet_sync_state'),
    of: (r: Resource): string => t(TABLE[r]),
  };

  /** One transaction on one client; ROLLBACK on error; a client whose ROLLBACK failed is destroyed. */
  async function tx<R>(fn: (q: Query) => Promise<R>): Promise<R> {
    const client = await pool.connect();
    let broken: unknown;
    try {
      await client.query('BEGIN');
      const r = await fn((text, vals) => client.query(text, vals));
      await client.query('COMMIT');
      return r;
    } catch (e) {
      await client.query('ROLLBACK').catch((re: unknown) => {
        broken = re ?? new Error('rollback failed');
      });
      throw e;
    } finally {
      client.release(broken);
    }
  }

  async function writeInventories(q: Query, row: { retailer: string; id: number; inventories: Inv[] }): Promise<void> {
    await q(`DELETE FROM ${T.inv} WHERE retailer = $1 AND product_id = $2`, [row.retailer, row.id]);
    const seen = new Map<number, Inv>();
    for (const i of row.inventories) seen.set(i.branchId, i);
    const list = [...seen.values()];
    if (list.length === 0) return;
    const n = INV_COLS.length;
    const tuples = list.map((_, k) => `(${INV_COLS.map((__, c) => `$${k * n + c + 1}`).join(', ')})`);
    await q(
      `INSERT INTO ${T.inv} (${INV_COLS.join(', ')}) VALUES ${tuples.join(', ')}`,
      list.flatMap((i) => [row.retailer, row.id, i.branchId, i.onHand, i.reserved, i.cost]),
    );
  }

  return {
    async upsert(resource, rows) {
      const res: UpsertResult = { inserted: 0, updated: 0, skippedStale: 0 };
      if (rows.length === 0) return res;
      const cols = COLS[resource];
      const names = cols.map(([c]) => c);
      const ph = cols.map(([, , ty], i) => `$${i + 1}${ty ? `::${ty}` : ''}`).join(', ');
      const set = cols.flatMap(([c, , ty], i) => (c === 'retailer' || c === 'id' ? [] : [`${c} = $${i + 1}${ty ? `::${ty}` : ''}`]));
      const insertSql =
        `INSERT INTO ${T.of(resource)} (${names.join(', ')}, synced_at) VALUES (${ph}, now()) ` +
        `ON CONFLICT (retailer, id) DO NOTHING RETURNING 1 AS ok`;
      const updateSql =
        `UPDATE ${T.of(resource)} SET ${set.join(', ')}, is_removed = false, removed_at = NULL, synced_at = now() ` +
        `WHERE retailer = $1 AND id = $2`;
      const hasModified = names.includes('modified_at');
      const selectSql =
        `SELECT is_removed, content_hash${hasModified ? ', modified_at' : ''} FROM ${T.of(resource)} ` +
        `WHERE retailer = $1 AND id = $2 FOR UPDATE`;

      return tx(async (q) => {
        // Stable lock order (retailer, id; stable for duplicates) so concurrent batches cannot deadlock.
        const ordered = [...(rows as ResourceRecord[Resource][])].sort((x, y) =>
          x.retailer < y.retailer ? -1 : x.retailer > y.retailer ? 1 : x.id - y.id,
        );
        for (const row of ordered) {
          const hash = contentHash(row.raw, OMIT[resource]);
          const vals = cols.map(([, get]) => stripNul(get({ ...row, __hash: hash })));
          const isProduct = resource === 'products';
          const inventories = isProduct ? (row as ResourceRecord['products']).inventories : [];

          const ins = await q(insertSql, vals);
          let write = true;
          if ((ins.rowCount ?? ins.rows.length) > 0) {
            res.inserted++;
          } else {
            const { rows: cur } = await q(selectSql, [row.retailer, row.id]);
            const c = cur[0];
            if (!c) throw new KiotVietError('row vanished during upsert', { kind: 'unknown' });
            if (!c.is_removed) {
              const a = validDate((row as { modifiedAt?: unknown }).modifiedAt);
              const b = toDate(c.modified_at);
              if (a && b) write = a.getTime() >= b.getTime();
              else {
                write = hash !== c.content_hash;
                if (!write && isProduct) {
                  const { rows: ir } = await q(
                    `SELECT branch_id, on_hand, reserved, cost FROM ${T.inv} WHERE retailer = $1 AND product_id = $2`,
                    [row.retailer, row.id],
                  );
                  const stored: Inv[] = ir.map((i: any) => ({
                    branchId: toNum(i.branch_id) as number,
                    onHand: toFloat(i.on_hand),
                    reserved: toFloat(i.reserved),
                    cost: toNum(i.cost),
                  }));
                  write = invKey(stored) !== invKey(inventories);
                }
              }
            }
            if (write) {
              await q(updateSql, vals);
              res.updated++;
            } else res.skippedStale++;
          }
          if (write && isProduct) await writeInventories(q, { retailer: row.retailer, id: row.id, inventories });
        }
        return res;
      });
    },

    async markRemoved(resource, retailer, ids, at) {
      const { rowCount } = await pool.query(
        `UPDATE ${T.of(resource)} SET is_removed = true, removed_at = $3, synced_at = now() ` +
          `WHERE retailer = $1 AND id = ANY($2::bigint[]) AND NOT is_removed`,
        [retailer, [...new Set(ids)], at],
      );
      return rowCount ?? 0;
    },

    async markMissingRemoved(resource, retailer, seenIds, at) {
      const { rowCount } = await pool.query(
        `UPDATE ${T.of(resource)} SET is_removed = true, removed_at = $3, synced_at = now() ` +
          `WHERE retailer = $1 AND NOT is_removed AND NOT (id = ANY($2::bigint[]))`,
        [retailer, [...new Set(seenIds)], at],
      );
      return rowCount ?? 0;
    },

    async getSyncState(retailer, resource) {
      const { rows } = await pool.query(
        `SELECT cursor_at, last_run_at, last_success_at, last_error, runs_since_full_scan FROM ${T.sync} WHERE retailer = $1 AND resource = $2`,
        [retailer, resource],
      );
      const s = rows[0];
      if (!s) return null;
      const state: SyncState = {
        retailer,
        resource,
        cursorAt: toDate(s.cursor_at),
        runsSinceFullScan: Number(s.runs_since_full_scan),
        lastRunAt: toDate(s.last_run_at),
        lastSuccessAt: toDate(s.last_success_at),
        lastError: s.last_error,
      };
      return state;
    },

    async setSyncState(s) {
      await pool.query(
        `INSERT INTO ${T.sync} (retailer, resource, cursor_at, last_run_at, last_success_at, last_error, runs_since_full_scan)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (retailer, resource) DO UPDATE SET cursor_at = EXCLUDED.cursor_at, last_run_at = EXCLUDED.last_run_at,
           last_success_at = EXCLUDED.last_success_at, last_error = EXCLUDED.last_error,
           runs_since_full_scan = EXCLUDED.runs_since_full_scan`,
        [s.retailer, s.resource, s.cursorAt, s.lastRunAt, s.lastSuccessAt, stripNul(s.lastError), s.runsSinceFullScan],
      );
    },

    /**
     * Session advisory lock on a dedicated connection (locks are reentrant per session, so a shared one would let
     * a nested call through). fn does not run on that connection. Holds one pool connection for the whole of fn, so
     * the pool max must be at least 2 (at least 3 with nested locks). If unlock fails the connection is destroyed.
     */
    async withLock<R>(retailer: string, resource: Resource, fn: () => Promise<R>): Promise<R | null> {
      const client = await pool.connect();
      const key = lockKey(schema ?? 'public', retailer, resource);
      let broken: unknown;
      try {
        let ok: boolean;
        try {
          ok = (await client.query('SELECT pg_try_advisory_lock($1::bigint) AS ok', [key])).rows[0]?.ok === true;
        } catch (e) {
          broken = e ?? new Error('lock failed');
          throw e;
        }
        if (!ok) return null;
        try {
          return await fn();
        } finally {
          try {
            const u = await client.query('SELECT pg_advisory_unlock($1::bigint) AS ok', [key]);
            if (u.rows[0]?.ok !== true) broken = new Error('advisory unlock returned false');
          } catch (e) {
            broken = e ?? new Error('unlock failed');
          }
        }
      } finally {
        client.release(broken);
      }
    },
  };
}

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { kiotvietMigration, kiotvietMigrations } from '../src/postgres/migrations/index.js';
import { KiotVietError } from '../src/errors.js';

const initial = kiotvietMigration('0001_initial');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * Released migrations are immutable: an app that already ran one never runs it again, so editing it
 * silently forks the schema. Change the schema by appending a new migration, then add its hash here.
 */
const RELEASED: Record<string, { up: string; down: string }> = {
  '0001_initial': {
    up: 'f8819df6f2cfcfcce0b99f539c8a47e269128e1e35732efb5ca7c4efe5647ed7',
    down: 'eac23ea12272862fd4e5206187ed76a8a442b78d5fa718b4e2618d2eec30ae4b',
  },
};

describe('kiotvietMigrations', () => {
  it('ids are NNNN_snake_case, unique and strictly ascending', () => {
    const ids = kiotvietMigrations.map((m) => m.id);
    for (const id of ids) expect(id).toMatch(/^\d{4}_[a-z0-9]+(?:_[a-z0-9]+)*$/);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
    expect(ids[0]).toBe('0001_initial');
  });

  it('list and entries are frozen', () => {
    expect(Object.isFrozen(kiotvietMigrations)).toBe(true);
    for (const m of kiotvietMigrations) expect(Object.isFrozen(m)).toBe(true);
  });

  it('kiotvietMigration looks up by id and rejects unknown ids', () => {
    expect(kiotvietMigration('0001_initial')).toBe(kiotvietMigrations[0]);
    expect(() => kiotvietMigration('0099_nope')).toThrow(KiotVietError);
    try {
      kiotvietMigration('0099_nope');
    } catch (e) {
      expect((e as KiotVietError).kind).toBe('config');
    }
  });

  it('released migrations are unchanged (append a new migration instead of editing)', () => {
    for (const [id, pin] of Object.entries(RELEASED)) {
      const m = kiotvietMigration(id);
      expect(sha(m.up), `${id}.up`).toBe(pin.up);
      expect(sha(m.down), `${id}.down`).toBe(pin.down);
    }
  });

  it('every migration is pinned once released', () => {
    expect(Object.keys(RELEASED)).toEqual(kiotvietMigrations.map((m) => m.id));
  });

  it('no migration qualifies a schema, grants, or creates extensions', () => {
    for (const m of kiotvietMigrations) {
      for (const sql of [m.up, m.down]) {
        expect(sql).not.toMatch(/\bpublic\./);
        expect(sql).not.toMatch(/\bGRANT\b/i);
        expect(sql).not.toMatch(/CREATE EXTENSION/i);
      }
    }
  });
});


const tables = [
  'kiotviet_products',
  'kiotviet_product_inventories',
  'kiotviet_branches',
  'kiotviet_users',
  'kiotviet_sale_channels',
  'kiotviet_bank_accounts',
  'kiotviet_sync_state',
];

describe('0001_initial', () => {
  it('up creates all 7 tables', () => {
    for (const t of tables) expect(initial.up).toMatch(new RegExp(`CREATE TABLE ${t} \\(`));
  });

  it('every table has retailer text NOT NULL', () => {
    const blocks = initial.up.split('CREATE TABLE ').slice(1);
    expect(blocks).toHaveLength(7);
    for (const b of blocks) expect(b).toMatch(/\(\s*retailer text NOT NULL,/);
  });

  it('inventories cascade from products', () => {
    expect(initial.up).toContain('ON DELETE CASCADE');
    expect(initial.up).toMatch(/FOREIGN KEY \(retailer, product_id\) REFERENCES kiotviet_products \(retailer, id\)/);
  });

  it('down drops all 7 tables, inventories before products', () => {
    const { down } = initial;
    for (const t of tables) expect(down).toContain(`DROP TABLE IF EXISTS ${t};`);
    expect(down.indexOf('DROP TABLE IF EXISTS kiotviet_product_inventories;')).toBeLessThan(
      down.indexOf('DROP TABLE IF EXISTS kiotviet_products;'),
    );
  });

  it('sync state has full-scan counter and cursor columns', () => {
    expect(initial.up).toContain('runs_since_full_scan integer NOT NULL DEFAULT 0');
    for (const c of ['cursor_at timestamptz', 'last_run_at timestamptz', 'last_success_at timestamptz', 'last_error text'])
      expect(initial.up).toContain(c);
  });

  it('products code index is plain, not unique', () => {
    expect(initial.up).toMatch(/CREATE INDEX kiotviet_products_code_idx ON kiotviet_products \(retailer, code\)/);
    expect(initial.up).not.toMatch(/CREATE UNIQUE INDEX/);
  });

  it('has removal columns and the other indexes', () => {
    const up = initial.up;
    expect(up).toContain('is_removed boolean NOT NULL DEFAULT false');
    expect(up).toContain('removed_at timestamptz');
    for (const c of ['barcode', 'master_product_id', 'modified_at'])
      expect(up).toContain(`ON kiotviet_products (retailer, ${c})`);
  });

  it('uses bigint money and numeric quantities, no schema qualifiers, no GRANT', () => {
    const up = initial.up;
    expect(up).toContain('base_price bigint');
    expect(up).toContain('cost bigint');
    expect(up).toContain('on_hand numeric');
    expect(up).not.toMatch(/\bpublic\./);
    for (const sql of [up, initial.down]) {
      expect(sql).not.toMatch(/\bGRANT\b/i);
      expect(sql).not.toMatch(/CREATE EXTENSION/i);
    }
  });

  it('product_type is nullable with no default', () => {
    expect(initial.up).toMatch(/product_type text,/);
    expect(initial.up).not.toContain("DEFAULT 'unknown'");
  });
});

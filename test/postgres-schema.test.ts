import { describe, expect, it } from 'vitest';
import { kiotvietSchemaSql } from '../src/postgres/schema.js';

const tables = [
  'kiotviet_products',
  'kiotviet_product_inventories',
  'kiotviet_branches',
  'kiotviet_users',
  'kiotviet_sale_channels',
  'kiotviet_bank_accounts',
  'kiotviet_sync_state',
];

describe('kiotvietSchemaSql', () => {
  it('up creates all 7 tables', () => {
    for (const t of tables) expect(kiotvietSchemaSql.up).toMatch(new RegExp(`CREATE TABLE ${t} \\(`));
  });

  it('every table has retailer text NOT NULL', () => {
    const blocks = kiotvietSchemaSql.up.split('CREATE TABLE ').slice(1);
    expect(blocks).toHaveLength(7);
    for (const b of blocks) expect(b).toMatch(/\(\s*retailer text NOT NULL,/);
  });

  it('inventories cascade from products', () => {
    expect(kiotvietSchemaSql.up).toContain('ON DELETE CASCADE');
    expect(kiotvietSchemaSql.up).toMatch(/FOREIGN KEY \(retailer, product_id\) REFERENCES kiotviet_products \(retailer, id\)/);
  });

  it('down drops all 7 tables, inventories before products', () => {
    const { down } = kiotvietSchemaSql;
    for (const t of tables) expect(down).toContain(`DROP TABLE IF EXISTS ${t};`);
    expect(down.indexOf('DROP TABLE IF EXISTS kiotviet_product_inventories;')).toBeLessThan(
      down.indexOf('DROP TABLE IF EXISTS kiotviet_products;'),
    );
  });

  it('sync state has full-scan counter and cursor columns', () => {
    expect(kiotvietSchemaSql.up).toContain('runs_since_full_scan integer NOT NULL DEFAULT 0');
    for (const c of ['cursor_at timestamptz', 'last_run_at timestamptz', 'last_success_at timestamptz', 'last_error text'])
      expect(kiotvietSchemaSql.up).toContain(c);
  });

  it('products code index is plain, not unique', () => {
    expect(kiotvietSchemaSql.up).toMatch(/CREATE INDEX kiotviet_products_code_idx ON kiotviet_products \(retailer, code\)/);
    expect(kiotvietSchemaSql.up).not.toMatch(/CREATE UNIQUE INDEX/);
  });

  it('has removal columns and the other indexes', () => {
    const up = kiotvietSchemaSql.up;
    expect(up).toContain('is_removed boolean NOT NULL DEFAULT false');
    expect(up).toContain('removed_at timestamptz');
    for (const c of ['barcode', 'master_product_id', 'modified_at'])
      expect(up).toContain(`ON kiotviet_products (retailer, ${c})`);
  });

  it('uses bigint money and numeric quantities, no schema qualifiers, no GRANT', () => {
    const up = kiotvietSchemaSql.up;
    expect(up).toContain('base_price bigint');
    expect(up).toContain('cost bigint');
    expect(up).toContain('on_hand numeric');
    expect(up).not.toMatch(/\bpublic\./);
    for (const sql of [up, kiotvietSchemaSql.down]) {
      expect(sql).not.toMatch(/\bGRANT\b/i);
      expect(sql).not.toMatch(/CREATE EXTENSION/i);
    }
  });

  it('product_type is nullable with no default', () => {
    expect(kiotvietSchemaSql.up).toMatch(/product_type text,/);
    expect(kiotvietSchemaSql.up).not.toContain("DEFAULT 'unknown'");
  });
});

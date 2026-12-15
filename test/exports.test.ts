import { describe, expect, it } from 'vitest';
import * as root from '../src/index.js';
import * as pg from '../src/postgres/index.js';

describe('public exports', () => {
  it('root runtime exports', () => {
    for (const name of [
      'createKiotVietClient', 'syncRetailer', 'resetCursor', 'createMemoryStore', 'fetchAccessToken',
      'KiotVietError', 'KiotVietPayloadError', 'normalizeProduct', 'normalizeBranch', 'normalizeUser',
      'normalizeSaleChannel', 'normalizeBankAccount', 'normalizeCustomer', 'normalizeOrder', 'normalizeInvoice',
      'toPhoneE164', 'parseReference',
    ]) {
      expect(typeof (root as Record<string, unknown>)[name], name).toBe('function');
    }
  });

  it('does not leak internals', () => {
    for (const name of ['unwrap', 'lockKey', 'createHttp', 'iteratePages']) {
      expect((root as Record<string, unknown>)[name], name).toBeUndefined();
    }
  });

  it('postgres subpath', () => {
    expect(typeof pg.createPostgresStore).toBe('function');
    expect(pg.kiotvietMigrations.map((m) => m.id)).toContain('0001_initial');
    expect(typeof pg.kiotvietMigration('0001_initial').up).toBe('string');
    expect((pg as Record<string, unknown>).kiotvietSchemaSql).toBeUndefined();
    expect((pg as Record<string, unknown>).lockKey).toBeUndefined();
  });
});

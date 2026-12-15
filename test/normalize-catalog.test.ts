import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KiotVietPayloadError } from '../src/errors.js';
import {
  normalizeBankAccount,
  normalizeBranch,
  normalizeProduct,
  normalizeSaleChannel,
  normalizeUser,
} from '../src/normalize/catalog.js';
import { rawProduct } from './helpers/builders.js';

const ctx = { retailer: 'shop' };
const body = (f: string): any => JSON.parse(readFileSync(new URL(`./fixtures/${f}.json`, import.meta.url), 'utf8')).body;

describe('normalizeProduct', () => {
  it('normalizes every fixture product', () => {
    const rows = [...body('products-page').data, body('product-detail')];
    expect(rows.length).toBeGreaterThan(1);
    for (const raw of rows) {
      const p = normalizeProduct(raw, ctx);
      expect(p.id).toBe(raw.id);
      expect(p.code).toBe(raw.code);
      expect(Number.isInteger(p.basePrice)).toBe(true);
      expect(p.retailer).toBe('shop');
      expect(p.isRemoved).toBe(false);
      expect(p.raw).toBe(raw);
      expect(p.inventories.length).toBe(raw.inventories.length);
    }
    const d = normalizeProduct(body('product-detail'), ctx);
    expect(d.productType).toBe('normal');
    expect(d.barcode).toBe('8809557517892');
    expect(d.inventories[0]).toEqual({ branchId: 1000022586, onHand: 0, reserved: 0, cost: 0 });
    expect(d.modifiedAt).toEqual(d.createdAt);
  });
  it('maps fields from a builder', () => {
    const p = normalizeProduct(
      rawProduct({
        attributes: [{ attributeName: 'Mau', attributeValue: 'Do' }],
        conversionValue: undefined,
        masterUnitId: 9,
        taxRate: '8',
        modifiedDate: '2026-12-05T10:00:00.0000000',
        basePrice: 100.4,
      }),
      ctx,
    );
    expect(p.attributes).toEqual([{ name: 'Mau', value: 'Do' }]);
    expect(p.conversionValue).toBe(1);
    expect(p.masterUnitId).toBe(9);
    expect(p.taxRate).toBe(8);
    expect(p.basePrice).toBe(100);
    expect(p.modifiedAt).toEqual(new Date('2026-12-05T03:00:00.000Z'));
    expect(p.unit).toBe('Hop');
    expect(p.weight).toBe(120);
  });
  it('productType: 1 combo, 2 normal, 3 service, missing/other null', () => {
    const t = (type: unknown) => normalizeProduct(rawProduct({ type }), ctx).productType;
    expect([t(1), t(2), t(3), t(undefined), t(9)]).toEqual(['combo', 'normal', 'service', null, null]);
  });
  it('warns on fractional basePrice', () => {
    const w: string[] = [];
    normalizeProduct(rawProduct({ basePrice: 1.5 }), { retailer: 'r', warn: (x) => w.push(x.code) });
    expect(w).toEqual(['non_integer_money']);
  });
  it('throws without id or code; ignores unknown fields', () => {
    expect(() => normalizeProduct(rawProduct({ id: undefined }), ctx)).toThrow(KiotVietPayloadError);
    expect(() => normalizeProduct(rawProduct({ code: undefined }), ctx)).toThrow(KiotVietPayloadError);
    expect(() => normalizeProduct(null, ctx)).toThrow(KiotVietPayloadError);
    expect(() => normalizeProduct(rawProduct({ weirdNew: { a: 1 } }), ctx)).not.toThrow();
  });
});

describe('other catalog resources', () => {
  it('branch', () => {
    const raw = body('branches').data[0];
    const b = normalizeBranch(raw, ctx);
    expect(b).toMatchObject({ id: raw.id, name: raw.branchName, phone: raw.contactNumber, isRemoved: false, address: null });
    expect(() => normalizeBranch({}, ctx)).toThrow(KiotVietPayloadError);
  });
  it('user', () => {
    const raw = body('users').data[0];
    expect(normalizeUser(raw, ctx)).toMatchObject({ id: raw.id, userName: raw.userName, name: raw.givenName, isRemoved: false });
    expect(() => normalizeUser({}, ctx)).toThrow(KiotVietPayloadError);
  });
  it('sale channel (id 0 is valid)', () => {
    const rows = body('sale-channels').data.map((r: unknown) => normalizeSaleChannel(r, ctx));
    expect(rows[0]).toMatchObject({ id: 0, name: 'Bán trực tiếp', isActive: true });
    expect(() => normalizeSaleChannel({}, ctx)).toThrow(KiotVietPayloadError);
  });
  it('bank account', () => {
    const a = normalizeBankAccount({ id: 3, bankName: 'ACB', accountNumber: '123', description: 'd', modifiedDate: '2026-12-01T00:00:00' }, ctx);
    expect(a).toMatchObject({ id: 3, bankName: 'ACB', accountNumber: '123', description: 'd', isRemoved: false });
    expect(a.modifiedAt).toEqual(new Date('2026-11-30T17:00:00.000Z'));
    expect(() => normalizeBankAccount({}, ctx)).toThrow(KiotVietPayloadError);
  });
});

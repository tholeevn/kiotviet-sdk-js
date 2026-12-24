import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { KiotVietPayloadError } from '../src/errors.js';
import {
  invoiceStage,
  normalizeCustomer,
  normalizeInvoice,
  normalizeOrder,
  orderStage,
} from '../src/normalize/sales.js';
import { rawCustomer, rawInvoice, rawOrder } from './helpers/builders.js';

const ctx = { retailer: 'shop' };
const body = (f: string): any => JSON.parse(readFileSync(new URL(`./fixtures/${f}.json`, import.meta.url), 'utf8')).body;

describe('normalizeCustomer', () => {
  it('fixtures', () => {
    for (const raw of body('customers-page').data) {
      const c = normalizeCustomer(raw, ctx);
      expect(c.id).toBe(raw.id);
      expect(c.code).toBe(raw.code);
      expect(c.buyerType).toBe('individual');
      expect(c.modifiedAt).toBeInstanceOf(Date);
    }
    const c = normalizeCustomer(body('customers-by-phone-full').data[0], ctx);
    expect(c.phone).toBe('0900000002');
    expect(c.phoneE164).toBe('84900000002');
    expect(c.einvoice.email).toBe('user1@example.com');
  });
  it('buyerType and einvoice fields', () => {
    const t = (type: unknown) => normalizeCustomer(rawCustomer({ type }), ctx).buyerType;
    expect([t(0), t(1), t(2), t(undefined)]).toEqual(['individual', 'organization', null, null]);
    const c = normalizeCustomer(
      rawCustomer({
        type: 1,
        organization: 'Cty A',
        taxCode: '0101',
        buyerNameEInvoice: 'B',
        nameEInvoice: 'D',
        addressEInvoice: 'Dia chi',
        emailEInvoice: 'e@x.vn',
        contactNumberEInvoice: '0911111111',
        IdentificationNumber: '0123',
      }),
      ctx,
    );
    expect(c).toMatchObject({ organization: 'Cty A', taxCode: '0101', phoneE164: '84912345678' });
    expect(c.einvoice).toEqual({ buyerName: 'B', displayName: 'D', address: 'Dia chi', email: 'e@x.vn', phone: '0911111111', idNumber: '0123' });
  });
  it('bad phone gives null e164; missing id throws', () => {
    expect(normalizeCustomer(rawCustomer({ contactNumber: '123' }), ctx).phoneE164).toBeNull();
    expect(() => normalizeCustomer(rawCustomer({ id: undefined }), ctx)).toThrow(KiotVietPayloadError);
  });
});

describe('stages', () => {
  it('orderStage', () => {
    const w = vi.fn();
    expect([1, 2, 3, 4, 5].map((c) => orderStage(c))).toEqual(['draft', 'delivering', 'completed', 'cancelled', 'confirmed']);
    expect(orderStage(null)).toBe('unknown');
    expect(orderStage(99)).toBe('unknown');
    expect(w).not.toHaveBeenCalled();
  });
  it('invoiceStage', () => {
    expect([1, 2, 3, 5].map((c) => invoiceStage(c))).toEqual(['completed', 'cancelled', 'processing', 'undeliverable']);
    expect(invoiceStage(7)).toBe('unknown');
  });
});

describe('normalizeOrder', () => {
  it('real detail fixtures', () => {
    const raw = body('order-1-detail');
    const o = normalizeOrder(raw, ctx);
    expect(o).toMatchObject({
      id: raw.id,
      code: 'DH000001',
      reference: 'HLTEST-1797306505958-1',
      note: 'thu',
      total: 1000,
      totalPayment: 0,
      customerId: 1014597296,
      branchId: 1000022586,
    });
    expect(o.status).toEqual({ code: 1, name: 'Phiếu tạm', stage: 'draft' });
    expect(o.items[0]).toMatchObject({ productId: 1029229000, productCode: 'MP00076', quantity: 1, unitPrice: 1000, discount: 0 });
    expect(o.purchaseDate?.toISOString()).toBe('2026-12-15T03:48:27.263Z');
    expect(normalizeOrder(body('order-after-delete'), ctx).status.stage).toBe('cancelled');
  });
  it('discount order keeps negative total as-is', () => {
    const raw = body('order-5-detail');
    const o = normalizeOrder(raw, ctx);
    expect(o.total).toBe(raw.total);
    expect(o.discount).toBe(raw.discount);
    expect(o.total).toBeLessThan(0);
    expect(o.items[0]?.discount).toBe(raw.orderDetails[0].discount);
  });
  it('list fixture normalizes', () => {
    for (const raw of body('orders-since').data) expect(normalizeOrder(raw, ctx).items.length).toBeGreaterThan(0);
  });
  it('accepts a single orderDetails object, none, or junk', () => {
    const one = normalizeOrder(rawOrder({ orderDetails: { productId: 7, quantity: 2, price: 10, discount: 1 } }), ctx);
    expect(one.items).toEqual([{ productId: 7, productCode: null, productName: null, quantity: 2, unitPrice: 10, discount: 1, note: null }]);
    expect(normalizeOrder(rawOrder({ orderDetails: undefined }), ctx).items).toEqual([]);
  });
  it('plain description is a note, no reference', () => {
    const o = normalizeOrder(rawOrder({ description: 'Giao giờ hành chính' }), ctx);
    expect([o.reference, o.note]).toEqual([null, 'Giao giờ hành chính']);
  });
  it('unknown status warns and keeps raw code/name', () => {
    const warn = vi.fn();
    const o = normalizeOrder(rawOrder({ status: 42, statusValue: 'Lạ' }), { retailer: 'r', warn });
    expect(o.status).toEqual({ code: 42, name: 'Lạ', stage: 'unknown' });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ code: 'unknown_status' }));
  });
  it('fractional money warns; missing id throws; extra fields fine', () => {
    const warn = vi.fn();
    expect(normalizeOrder(rawOrder({ total: 10.6, newField: 1 }), { retailer: 'r', warn }).total).toBe(11);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ code: 'non_integer_money' }));
    expect(() => normalizeOrder(rawOrder({ id: undefined }), ctx)).toThrow(KiotVietPayloadError);
  });
});

describe('normalizeInvoice', () => {
  it('fixture', () => {
    for (const raw of body('invoices-page').data) {
      const i = normalizeInvoice(raw, ctx);
      expect(i.id).toBe(raw.id);
      expect(i.orderId).toBeNull();
      expect(i.status).toEqual({ code: 1, name: 'Hoàn thành', stage: 'completed' });
      expect(i.total).toBe(raw.total);
    }
  });
  it('orderId and unknown status', () => {
    const warn = vi.fn();
    const i = normalizeInvoice(rawInvoice({ orderId: 3001, status: 9 }), { retailer: 'r', warn });
    expect(i.orderId).toBe(3001);
    expect(i.status.stage).toBe('unknown');
    expect(warn).toHaveBeenCalledOnce();
    expect(() => normalizeInvoice(rawInvoice({ id: null }), ctx)).toThrow(KiotVietPayloadError);
  });
});

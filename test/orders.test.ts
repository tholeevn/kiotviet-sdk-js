import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createKiotVietClient, type KiotVietClientOptions } from '../src/client.js';
import { KiotVietError } from '../src/errors.js';
import { buildOrderBody, validateOrderInput, type CreateOrderInput } from '../src/orders.js';
import { fakeFetch, type FakeCall, type FakeResponse } from './helpers/fake-fetch.js';
import { rawInvoice, rawOrder } from './helpers/builders.js';

const TOKEN: FakeResponse = { json: { access_token: 'TKN', expires_in: 86400 } };
const fixtureFile = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url), 'utf8'));
const NOW = new Date('2026-12-15T01:00:00Z');
const DEFAULTS = { branchId: 9, soldById: 4 };

const tracked: FakeCall[][] = [];

function setup(responses: FakeResponse[], extra: Partial<KiotVietClientOptions> = {}) {
  const f = fakeFetch([TOKEN, ...responses]);
  const client = createKiotVietClient({
    clientId: 'cid',
    clientSecret: 'secret-xyz',
    retailer: 'shop1',
    defaults: DEFAULTS,
    fetch: f.fetch,
    sleep: async () => {},
    maxRetries: 0,
    now: () => NOW,
    ...extra,
  });
  const api = () => f.calls.slice(1);
  tracked.push(f.calls);
  return { client, api };
}

async function errOf(p: Promise<unknown>): Promise<KiotVietError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof KiotVietError) return e;
    throw e;
  }
  throw new Error('expected rejection');
}

function kind(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof KiotVietError ? e.kind : 'other';
  }
  return undefined;
}

const full: CreateOrderInput = {
  reference: 'HL-1',
  customer: { id: 5 },
  items: [{ product: { code: 'SP1' }, quantity: 2, unitPrice: 150000, discount: 10000, taxId: 4 }],
  orderDiscount: 5000,
  note: 'Giao sáng',
  delivery: { receiver: 'B', phone: '0912345678', address: '1 Phố', fee: 30000, trackingCode: 'VTP1', partnerCode: 'VTP', weightGrams: 500 },
  prepayment: { amount: 100000, method: 'transfer', bankAccountId: 2 },
};
const min: CreateOrderInput = { reference: 'HL-1', customer: { id: 5 }, items: [{ product: { id: 7 }, quantity: 1, unitPrice: 1000 }] };

const list = (data: unknown[]): FakeResponse => ({ json: { total: data.length, pageSize: 100, data } });

describe('buildOrderBody', () => {
  it('builds the full body', () => {
    expect(buildOrderBody(full, DEFAULTS)).toEqual({
      makeInvoice: false,
      branchId: 9,
      soldById: 4,
      description: '[HL:HL-1] Giao sáng',
      discount: 5000,
      customer: { id: 5 },
      orderDetails: [{ productCode: 'SP1', quantity: 2, price: 150000, discount: 10000, OrderDetailTaxs: [{ taxId: 4 }] }],
      orderDelivery: {
        receiver: 'B',
        contactNumber: '0912345678',
        address: '1 Phố',
        price: 30000,
        deliveryCode: 'VTP1',
        partnerDelivery: { code: 'VTP' },
        weight: 500,
      },
      method: 'Transfer',
      totalPayment: 100000,
      accountId: 2,
    });
  });

  it('matches the live-accepted minimal body and omits undefined keys', () => {
    const live = fixtureFile('order-create-min')._requestBody;
    const b = buildOrderBody({ ...min, items: [{ product: { id: 1029229000 }, quantity: 1, unitPrice: 1000 }] }, { branchId: 1000022586 });
    expect(b).toEqual({
      makeInvoice: false,
      branchId: 1000022586,
      description: '[HL:HL-1]',
      customer: { id: 5 },
      orderDetails: [{ productId: 1029229000, quantity: 1, price: 1000 }],
      totalPayment: 0,
    });
    expect(Object.keys(live).sort()).toEqual(['branchId', 'customer', 'description', 'makeInvoice', 'orderDetails']);
    expect('method' in b || 'accountId' in b).toBe(false);
  });

  it('sends purchaseDate only when the caller sets it (KiotViet rejects it unless the sale-time setting is on)', () => {
    expect('purchaseDate' in buildOrderBody(min, DEFAULTS)).toBe(false);
    expect(buildOrderBody({ ...min, purchaseDate: NOW }, DEFAULTS).purchaseDate).toBe('2026-12-15T08:00:00');
  });

  it('sends customer code and the live delivery keys', () => {
    const b = buildOrderBody({ ...min, customer: { code: 'KH1' }, delivery: { receiver: 'B', phone: '0900000099', address: 'x', fee: 30000 } }, DEFAULTS);
    expect(b.customer).toEqual({ code: 'KH1' });
    expect(b.orderDelivery).toEqual({ receiver: 'B', contactNumber: '0900000099', address: 'x', price: 30000 });
    expect(Object.keys(fixtureFile('order-create-delivery')._requestBody.orderDelivery).sort()).toEqual(['address', 'contactNumber', 'price', 'receiver']);
  });
});

describe('validateOrderInput', () => {
  const v = (patch: Partial<CreateOrderInput>, d: { branchId?: number; soldById?: number } = DEFAULTS) => kind(() => validateOrderInput({ ...min, ...patch }, d));
  it('accepts valid input', () => {
    expect(v({})).toBeUndefined();
    // Đơn giá lẻ tối đa 2 chữ số (KiotViet `price: decimal`), KiotViet tự làm tròn thành tiền.
    expect(v({ items: [{ product: { id: 1 }, quantity: 4, unitPrice: 280090.5 }, { product: { id: 2 }, quantity: 3, unitPrice: 333333.33 }] })).toBeUndefined();
    expect(kind(() => validateOrderInput(full, DEFAULTS))).toBeUndefined();
  });
  it.each([
    ['empty reference', { reference: '' }],
    ['bracket', { reference: 'a]b' }],
    ['51 chars', { reference: 'x'.repeat(51) }],
    ['leading space', { reference: ' HL-1' }],
    ['no items', { items: [] }],
    ['qty 0', { items: [{ product: { id: 1 }, quantity: 0, unitPrice: 1 }] }],
    ['qty -1', { items: [{ product: { id: 1 }, quantity: -1, unitPrice: 1 }] }],
    ['qty NaN', { items: [{ product: { id: 1 }, quantity: NaN, unitPrice: 1 }] }],
    ['price 3 decimals', { items: [{ product: { id: 1 }, quantity: 1, unitPrice: 1.505 }] }],
    ['price NaN', { items: [{ product: { id: 1 }, quantity: 1, unitPrice: NaN }] }],
    ['price -1', { items: [{ product: { id: 1 }, quantity: 1, unitPrice: -1 }] }],
    ['discount -1', { items: [{ product: { id: 1 }, quantity: 1, unitPrice: 1, discount: -1 }] }],
    ['orderDiscount 0.5', { orderDiscount: 0.5 }],
    ['long note', { note: 'x'.repeat(300) }],
    ['bad customer', { customer: {} as never }],
  ])('rejects %s', (_n, patch) => {
    expect(v(patch as Partial<CreateOrderInput>)).toBe('validation');
  });
  it('rejects a missing branchId', () => {
    expect(v({}, {})).toBe('validation');
    expect(v({ branchId: 3 }, {})).toBeUndefined();
  });
});

describe('createOrder', () => {
  it('posts once and returns the created order', async () => {
    const live = fixtureFile('order-create-min');
    const { client, api } = setup([{ json: live.body }]);
    const r = await client.createOrder({ ...min, reference: 'HLTEST-1797306505958-1', expectedTotal: 1000 });
    expect(api()).toHaveLength(1);
    expect(api()[0]?.init.method).toBe('POST');
    expect(api()[0]?.url).toContain('/orders');
    expect((api()[0]?.body as Record<string, unknown>).makeInvoice).toBe(false);
    expect(r).toMatchObject({ id: 1015933812, code: 'DH000001', reference: 'HLTEST-1797306505958-1', total: 1000, warnings: [] });
    expect(r.status.stage).toBe('draft');
  });

  it('warns on total mismatch and never deletes', async () => {
    const { client, api } = setup([{ json: rawOrder({ id: 55, total: 285000, totalPayment: 100000 }) }]);
    const r = await client.createOrder({ ...full, expectedTotal: 290000 });
    expect(r.warnings.map((w) => w.code)).toEqual(['total_mismatch']);
    expect(api()).toHaveLength(1);
    expect(api().some((c) => c.init.method === 'DELETE')).toBe(false);
  });

  it('unwraps a { data } envelope', async () => {
    const { client } = setup([{ json: { data: rawOrder({ id: 56 }) } }]);
    expect((await client.createOrder(min)).id).toBe(56);
  });

  it('validates without calling the API', async () => {
    const { client, api } = setup([{ json: rawOrder() }]);
    expect((await errOf(client.createOrder({ ...min, items: [] }))).kind).toBe('validation');
    expect(api()).toHaveLength(0);
  });

  it('passes uncertain through after a single request', async () => {
    const { client, api } = setup([{ throws: Object.assign(new Error('t'), { name: 'TimeoutError' }) }]);
    expect((await errOf(client.createOrder(min))).kind).toBe('uncertain');
    expect(api()).toHaveLength(1);
  });

  it('passes a 420 through as bad_request', async () => {
    const f = fixtureFile('order-error-no-branch');
    const { client, api } = setup([{ status: 420, json: f.body }]);
    expect((await errOf(client.createOrder(min))).kind).toBe('bad_request');
    expect(api()).toHaveLength(1);
  });
});

describe('findOrderByReference', () => {
  it('matches the exact reference only, from lastModifiedFrom', async () => {
    const since = new Date('2026-12-15T00:00:00Z');
    const { client, api } = setup([
      list([
        rawOrder({ id: 1, description: '[HL:HL-1] x' }),
        rawOrder({ id: 2, description: '[HL:HL-10] x' }),
        rawOrder({ id: 3, description: '[HL:HL-1] y' }),
        rawOrder({ id: 4, description: 'abc' }),
      ]),
    ]);
    const r = await client.findOrderByReference('HL-1', { since });
    expect(r.map((o) => o.id)).toEqual([1, 3]);
    expect(api()).toHaveLength(1);
    expect(api()[0]?.url).toContain('lastModifiedFrom=2026-12-15T07%3A00%3A00');
  });

  it('reads every page', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => rawOrder({ id: i + 1, description: 'x' }));
    page1[99] = rawOrder({ id: 100, description: '[HL:HL-1]' });
    const { client, api } = setup([
      { json: { total: 101, pageSize: 100, data: page1 } },
      { json: { total: 101, pageSize: 100, data: [rawOrder({ id: 101, description: '[HL:HL-1]' })] } },
    ]);
    const r = await client.findOrderByReference('HL-1', { since: NOW });
    expect(r.map((o) => o.id)).toEqual([100, 101]);
    expect(api()).toHaveLength(2);
  });

  it('works on the real orders-since fixture', async () => {
    const fx = fixtureFile('orders-since').body;
    const ref = fx.data.map((d: { description?: string }) => /^\[HL:([^\]]+)\]/.exec(d.description ?? '')?.[1]).find(Boolean);
    const { client } = setup([{ json: fx }]);
    const r = await client.findOrderByReference(ref, { since: NOW });
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((o) => o.reference === ref)).toBe(true);
  });

  it('validates its arguments', async () => {
    const { client, api } = setup([list([])]);
    expect((await errOf(client.findOrderByReference('', { since: NOW }))).kind).toBe('validation');
    expect((await errOf(client.findOrderByReference('HL-1', { since: new Date('x') }))).kind).toBe('validation');
    expect(api()).toHaveLength(0);
  });
});

describe('getOrderInvoicing', () => {
  it('reports no invoice', async () => {
    const { client, api } = setup([{ json: rawOrder({ id: 55 }) }, list([])]);
    const r = await client.getOrderInvoicing(55);
    expect(r).toMatchObject({ invoiced: false, activeInvoice: null, warnings: [] });
    expect(api().map((c) => c.url)).toEqual([expect.stringContaining('/orders/55'), expect.stringContaining('/invoices?orderId=55')]);
  });

  it('warns completed_without_invoice for a completed order with no invoice', async () => {
    const { client } = setup([{ json: rawOrder({ id: 55, status: 3, statusValue: 'Hoàn thành' }) }, list([])]);
    const r = await client.getOrderInvoicing(55);
    expect(r.warnings.map((w) => w.code)).toEqual(['completed_without_invoice']);
  });

  it('ignores cancelled invoices', async () => {
    const { client } = setup([
      { json: rawOrder({ id: 55 }) },
      list([rawInvoice({ id: 10, status: 2, statusValue: 'Đã hủy' }), rawInvoice({ id: 11 })]),
    ]);
    const r = await client.getOrderInvoicing(55);
    expect(r.invoiced).toBe(true);
    expect(r.activeInvoice?.id).toBe(11);
    expect(r.invoices).toHaveLength(2);
  });

  it('warns on several active invoices and picks the lowest id', async () => {
    const { client } = setup([{ json: rawOrder({ id: 55 }) }, list([rawInvoice({ id: 12 }), rawInvoice({ id: 9 })])]);
    const r = await client.getOrderInvoicing(55);
    expect(r.activeInvoice?.id).toBe(9);
    expect(r.warnings.map((w) => w.code)).toEqual(['multiple_active_invoices']);
  });

  it('rejects bad ids without a request', async () => {
    const { client, api } = setup([{ json: rawOrder() }]);
    for (const id of [0, -1, 1.5, NaN]) expect((await errOf(client.getOrderInvoicing(id))).kind).toBe('validation');
    expect(api()).toHaveLength(0);
  });
});

describe('cancelOrder', () => {
  const del: FakeResponse = { json: { message: 'Xóa dữ liệu thành công' } };

  it('refuses when an active invoice exists', async () => {
    const { client, api } = setup([{ json: rawOrder({ id: 55 }) }, list([rawInvoice({ id: 11 })]), del]);
    const e = await errOf(client.cancelOrder(55));
    expect(e.kind).toBe('conflict');
    expect((e.existing as { id: number }).id).toBe(11);
    expect(api().some((c) => c.init.method === 'DELETE')).toBe(false);
  });

  it('blocks cancel on an active invoice even when its orderCode mismatches', async () => {
    const { client, api } = setup([{ json: rawOrder({ id: 55, code: 'DH55' }) }, list([rawInvoice({ id: 11, orderCode: 'OTHER' })]), del]);
    const e = await errOf(client.cancelOrder(55));
    expect(e.kind).toBe('conflict');
    expect((e.existing as { id: number }).id).toBe(11);
    expect(api().filter((c) => c.init.method === 'DELETE')).toHaveLength(0);
  });

  it('does not delete an already cancelled order', async () => {
    const fx = fixtureFile('order-after-delete').body;
    const { client, api } = setup([{ json: fx }, list([]), del]);
    expect(await client.cancelOrder(fx.id)).toEqual({ alreadyCancelled: true });
    expect(api()).toHaveLength(2);
    expect(api().some((c) => c.init.method === 'DELETE')).toBe(false);
  });

  it('refuses to DELETE a completed / delivering / unknown order even with no invoice found', async () => {
    for (const [status, statusValue] of [[3, 'Hoàn thành'], [2, 'Đang giao hàng'], [99, 'Lạ']] as const) {
      const { client, api } = setup([{ json: rawOrder({ id: 55, status, statusValue }) }, list([]), del]);
      const e = await errOf(client.cancelOrder(55));
      expect(e.kind).toBe('conflict');
      expect((e.existing as { id: number }).id).toBe(55);
      expect(api().filter((c) => c.init.method === 'DELETE')).toHaveLength(0);
    }
  });

  it('deletes a confirmed order', async () => {
    const { client, api } = setup([{ json: rawOrder({ id: 55, status: 5, statusValue: 'Đã xác nhận' }) }, list([]), del]);
    expect(await client.cancelOrder(55)).toEqual({ alreadyCancelled: false });
    expect(api().filter((c) => c.init.method === 'DELETE')).toHaveLength(1);
  });

  it('deletes otherwise, with IsVoidPayment', async () => {
    const a = setup([{ json: rawOrder({ id: 55 }) }, list([rawInvoice({ id: 11, status: 2, statusValue: 'Đã hủy' })]), del]);
    expect(await a.client.cancelOrder(55)).toEqual({ alreadyCancelled: false });
    const d = a.api()[2];
    expect(d?.init.method).toBe('DELETE');
    expect(d?.url).toContain('/orders/55?IsVoidPayment=false');

    const b = setup([{ json: rawOrder({ id: 55 }) }, list([]), del]);
    await b.client.cancelOrder(55, { voidPayments: true });
    expect(b.api()[2]?.url).toContain('/orders/55?IsVoidPayment=true');
  });

  it('lets a 404 order propagate as not_found and never deletes', async () => {
    const { client, api } = setup([{ status: 404, json: 0 }]);
    expect((await errOf(client.cancelOrder(55))).kind).toBe('not_found');
    expect(api()).toHaveLength(1);
  });

  it('does not swallow a 404 from the invoices list', async () => {
    const { client, api } = setup([{ json: rawOrder({ id: 55 }) }, { status: 404, json: 0 }]);
    expect((await errOf(client.cancelOrder(55))).kind).toBe('not_found');
    expect(api().some((c) => c.init.method === 'DELETE')).toBe(false);
  });

  it('keeps an uncertain DELETE uncertain', async () => {
    const { client, api } = setup([
      { json: rawOrder({ id: 55 }) },
      list([]),
      { throws: Object.assign(new Error('t'), { name: 'TimeoutError' }) },
    ]);
    expect((await errOf(client.cancelOrder(55))).kind).toBe('uncertain');
    expect(api().filter((c) => c.init.method === 'DELETE')).toHaveLength(1);
  });

  it('rejects bad ids without a request', async () => {
    const { client, api } = setup([{ json: rawOrder() }]);
    expect((await errOf(client.cancelOrder(0))).kind).toBe('validation');
    expect(api()).toHaveLength(0);
  });
});

describe('post-create failures', () => {
  it('reports a 200 response without an id as uncertain after one request', async () => {
    const { client, api } = setup([{ json: { message: 'ok' } }]);
    const e = await errOf(client.createOrder(min));
    expect(e.kind).toBe('uncertain');
    expect(e.raw).toEqual({});
    expect(api()).toHaveLength(1);
  });

  it('keeps only id, code, status and total of the response in the uncertain raw (no customer data)', async () => {
    const { client } = setup([{ json: rawOrder({ id: 'abc', total: 1000, customerName: 'Secret', orderDelivery: { receiver: 'Secret', contactNumber: '0900000000' } }) }]);
    const e = await errOf(client.createOrder(min));
    expect(e.kind).toBe('uncertain');
    expect(e.raw).toEqual({ id: 'abc', code: 'DH000001', status: 1, total: 1000 });
    expect(JSON.stringify(e.raw)).not.toContain('Secret');
  });

  it('survives a throwing onWarning', async () => {
    const { client, api } = setup([{ json: rawOrder({ id: 55, total: 285000, totalPayment: 100000 }) }], {
      onWarning: () => {
        throw new Error('boom');
      },
    });
    const r = await client.createOrder({ ...min, expectedTotal: 290000 });
    expect(r.warnings.map((w) => w.code)).toEqual(['total_mismatch']);
    expect(api()).toHaveLength(1);
  });

  it('collects normalizer warnings and a payment mismatch', async () => {
    const seen: string[] = [];
    const { client } = setup([{ json: rawOrder({ id: 55, total: 1000.4, totalPayment: 0 }) }], { onWarning: (w) => seen.push(w.code) });
    const r = await client.createOrder({ ...min, prepayment: { amount: 500, method: 'cash' } });
    expect(r.warnings.map((w) => w.code).sort()).toEqual(['non_integer_money', 'payment_mismatch']);
    expect(seen.sort()).toEqual(['non_integer_money', 'payment_mismatch']);
  });
});

describe('invoice ownership and input checks', () => {
  it('excludes invoices belonging to another order', async () => {
    const { client } = setup([
      { json: rawOrder({ id: 55, code: 'DH55' }) },
      list([rawInvoice({ id: 1, orderCode: 'DH99' }), rawInvoice({ id: 2, orderCode: 'DH55' }), rawInvoice({ id: 3, orderCode: '', orderId: 77 })]),
    ]);
    const r = await client.getOrderInvoicing(55);
    expect(r.invoices.map((i) => i.id)).toEqual([2]);
    expect(r.warnings.filter((w) => w.code === 'invoice_order_mismatch')).toHaveLength(2);
  });

  it('validates delivery phone, method and purchaseDate', () => {
    const d = { receiver: 'B', address: 'x' };
    expect(kind(() => validateOrderInput({ ...min, delivery: { ...d, phone: '123' } }, DEFAULTS))).toBe('validation');
    expect(kind(() => validateOrderInput({ ...min, prepayment: { amount: 1, method: 'toString' as never } }, DEFAULTS))).toBe('validation');
    expect(kind(() => validateOrderInput({ ...min, purchaseDate: new Date('x') }, DEFAULTS))).toBe('validation');
    expect(buildOrderBody({ ...min, delivery: { ...d, phone: '+84 912 345 678' } }, DEFAULTS).orderDelivery).toMatchObject({ contactNumber: '0912345678' });
  });
});

describe('invoice safety', () => {
  it('no request in this whole file was a write to /invoices, /payments or /einvoices', () => {
    const calls = tracked.flat();
    expect(calls.length).toBeGreaterThan(20);
    const bad = calls.filter((c) => (c.init.method ?? 'GET') !== 'GET' && /^\/(invoices|payments|einvoices)/i.test(new URL(c.url).pathname));
    expect(bad).toEqual([]);
  });
});

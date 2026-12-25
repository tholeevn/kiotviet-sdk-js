import { describe, expect, it } from 'vitest';
import { createKiotVietClient } from '../src/client.js';
import { KiotVietError } from '../src/errors.js';
import { buildInvoiceBody, validateInvoiceInput, type CreateInvoiceInput } from '../src/invoices.js';
import { fakeFetch, type FakeResponse } from './helpers/fake-fetch.js';
import { rawInvoice } from './helpers/builders.js';

const TOKEN: FakeResponse = { json: { access_token: 'TKN', expires_in: 86400 } };
const NOW = new Date('2026-12-15T01:00:00Z');
const DEFAULTS = { branchId: 9, soldById: 4 };

function setup(responses: FakeResponse[]) {
  const f = fakeFetch([TOKEN, ...responses]);
  const client = createKiotVietClient({
    clientId: 'cid', clientSecret: 'secret-xyz', retailer: 'shop1', defaults: DEFAULTS,
    fetch: f.fetch, sleep: async () => {}, maxRetries: 0, now: () => NOW,
  });
  return { client, api: () => f.calls.slice(1) };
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

const input: CreateInvoiceInput = {
  reference: 'DH1',
  customer: { id: 5 },
  saleChannelId: 3,
  items: [
    { product: { id: 7 }, quantity: 2, unitPrice: 100000.5 },
    { product: { id: 8 }, quantity: 1, unitPrice: 154000 },
  ],
  orderDiscount: 5000,
  payment: { method: 'transfer', accountId: 77, amount: 350001 },
};
const list = (data: unknown[]): FakeResponse => ({ json: { total: data.length, pageSize: 100, data } });

describe('buildInvoiceBody', () => {
  it('builds a plain-sale invoice paid in full by transfer', () => {
    const b = buildInvoiceBody(input, DEFAULTS);
    expect(b).toEqual({
      branchId: 9, soldById: 4, saleChannelId: 3, customerId: 5, description: '[HL:DH1]', discount: 5000,
      invoiceDetails: [{ productId: 7, quantity: 2, price: 100000.5 }, { productId: 8, quantity: 1, price: 154000 }],
      totalPayment: 350001, method: 'Transfer', accountId: 77, usingCod: false,
    });
    for (const k of ['purchaseDate', 'deliveryDetail', 'orderId', 'makeInvoice', 'customer']) expect(b).not.toHaveProperty(k);
  });

  it('without payment: nothing collected (whole invoice owed), no method or account', () => {
    const { payment: _p, ...owed } = input;
    const b = buildInvoiceBody(owed, DEFAULTS);
    expect(b.totalPayment).toBe(0);
    expect(b).not.toHaveProperty('method');
    expect(b).not.toHaveProperty('accountId');
    expect(b.usingCod).toBe(false);
  });

  it('amount 0: nothing collected, still marked as transfer to the account', () => {
    const b = buildInvoiceBody({ ...input, payment: { method: 'transfer', accountId: 77, amount: 0 } }, DEFAULTS);
    expect(b).toMatchObject({ totalPayment: 0, method: 'Transfer', accountId: 77, usingCod: false });
  });

  it('sends a note after the reference and product codes when given', () => {
    const b = buildInvoiceBody({ ...input, note: 'x', items: [{ product: { code: 'SP1' }, quantity: 1, unitPrice: 1000 }] }, DEFAULTS);
    expect(b.description).toBe('[HL:DH1] x');
    expect(b.invoiceDetails).toEqual([{ productCode: 'SP1', quantity: 1, price: 1000 }]);
  });
});

describe('validateInvoiceInput', () => {
  it.each([
    ['accountId 0', { payment: { method: 'transfer', accountId: 0, amount: 1 } }],
    ['accountId 1.5', { payment: { method: 'transfer', accountId: 1.5, amount: 1 } }],
    ['amount negative', { payment: { method: 'transfer', accountId: 1, amount: -1 } }],
    ['amount 3 decimals', { payment: { method: 'transfer', accountId: 1, amount: 1.005 } }],
    ['method cash', { payment: { method: 'cash', accountId: 1, amount: 1 } }],
    ['customer by code', { customer: { code: 'KH1' } }],
    ['unit price 3 decimals', { items: [{ product: { id: 7 }, quantity: 1, unitPrice: 1.505 }] }],
    ['no items', { items: [] }],
  ])('rejects %s', (_n, over) => {
    expect(kind(() => validateInvoiceInput({ ...input, ...over } as CreateInvoiceInput, DEFAULTS))).toBe('validation');
  });

  it('accepts valid input', () => {
    expect(kind(() => validateInvoiceInput(input, DEFAULTS))).toBeUndefined();
  });

  it('accepts a 0 dong transfer', () => {
    expect(kind(() => validateInvoiceInput({ ...input, payment: { method: 'transfer', accountId: 1, amount: 0 } }, DEFAULTS))).toBeUndefined();
  });

  it('accepts input without payment', () => {
    const { payment: _p, ...owed } = input;
    expect(kind(() => validateInvoiceInput(owed, DEFAULTS))).toBeUndefined();
  });
});

describe('createInvoice', () => {
  it('posts once to /invoices and returns the invoice', async () => {
    const { client, api } = setup([{ json: rawInvoice({ id: 91, code: 'HD000091', total: 350001, totalPayment: 350001, description: '[HL:DH1]' }) }]);
    const r = await client.createInvoice({ ...input, expectedTotal: 350001 });
    expect(api()).toHaveLength(1);
    expect(api()[0]?.init.method).toBe('POST');
    expect(new URL(api()[0]!.url).pathname).toBe('/invoices');
    expect(r).toMatchObject({ id: 91, code: 'HD000091', reference: 'DH1', total: 350001, totalPayment: 350001, warnings: [] });
  });

  it('warns on total and payment mismatch', async () => {
    const { client } = setup([{ json: { data: rawInvoice({ id: 92, total: 350000, totalPayment: 350000 }) } }]);
    const r = await client.createInvoice({ ...input, expectedTotal: 350001 });
    expect(r.warnings.map((w) => w.code)).toEqual(['total_mismatch', 'payment_mismatch']);
  });

  it('without payment: warns when KiotViet records a payment anyway', async () => {
    const { payment: _p, ...owed } = input;
    const { client } = setup([{ json: rawInvoice({ id: 93, total: 350001, totalPayment: 350001 }) }]);
    const r = await client.createInvoice({ ...owed, expectedTotal: 350001 });
    expect(r.warnings.map((w) => w.code)).toEqual(['payment_mismatch']);
  });

  it('validates without calling the API', async () => {
    const { client, api } = setup([{ json: rawInvoice() }]);
    expect((await errOf(client.createInvoice({ ...input, items: [] }))).kind).toBe('validation');
    expect(api()).toHaveLength(0);
  });

  it('reports an unreadable body after POST as uncertain', async () => {
    const { client, api } = setup([{ json: { nope: true } }]);
    expect((await errOf(client.createInvoice(input))).kind).toBe('uncertain');
    expect(api()).toHaveLength(1);
  });

  it('passes a timeout through as uncertain after a single request', async () => {
    const { client, api } = setup([{ throws: Object.assign(new Error('t'), { name: 'TimeoutError' }) }]);
    expect((await errOf(client.createInvoice(input))).kind).toBe('uncertain');
    expect(api()).toHaveLength(1);
  });
});

describe('findInvoiceByReference', () => {
  it('filters by customer and purchase date, keeps live invoices with the exact reference', async () => {
    const since = new Date('2026-12-15T00:00:00Z');
    const { client, api } = setup([list([
      rawInvoice({ id: 1, description: '[HL:DH1]' }),
      rawInvoice({ id: 2, description: '[HL:DH10]' }),
      rawInvoice({ id: 3, description: '[HL:DH1] x', status: 2, statusValue: 'Đã hủy' }),
      rawInvoice({ id: 4, description: '[HL:DH1] y' }),
      rawInvoice({ id: 5, description: '' }),
    ])]);
    const r = await client.findInvoiceByReference('DH1', { since, customerId: 5 });
    expect(r.map((x) => x.id)).toEqual([1, 4]);
    expect(r[0]?.reference).toBe('DH1');
    const url = api()[0]!.url;
    expect(new URL(url).pathname).toBe('/invoices');
    expect(url).toContain('customerIds=5');
    expect(url).toContain('fromPurchaseDate=2026-12-15T07%3A00%3A00');
  });

  it('list rows without a description key (KiotViet list omits it) are read in detail; cancelled rows are not', async () => {
    const since = new Date('2026-12-15T00:00:00Z');
    const { client, api } = setup([
      list([rawInvoice({ id: 7 }), rawInvoice({ id: 8, status: 2, statusValue: 'Đã hủy' }), rawInvoice({ id: 9, description: '' }), rawInvoice({ id: 10 })]),
      { json: rawInvoice({ id: 7, description: '[HL:DH1] ghi chú' }) },
      { json: rawInvoice({ id: 10, description: 'khác' }) },
    ]);
    const r = await client.findInvoiceByReference('DH1', { since, customerId: 5 });
    expect(r.map((x) => x.id)).toEqual([7]);
    expect(api().slice(1).map((c) => new URL(c.url).pathname)).toEqual(['/invoices/7', '/invoices/10']);
  });

  it('validates its arguments', async () => {
    const { client, api } = setup([list([])]);
    expect((await errOf(client.findInvoiceByReference('', { since: NOW, customerId: 5 }))).kind).toBe('validation');
    expect((await errOf(client.findInvoiceByReference('DH1', { since: new Date('x'), customerId: 5 }))).kind).toBe('validation');
    expect((await errOf(client.findInvoiceByReference('DH1', { since: NOW, customerId: 0 }))).kind).toBe('validation');
    expect(api()).toHaveLength(0);
  });
});

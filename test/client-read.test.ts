import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createKiotVietClient, type KiotVietClientOptions } from '../src/client.js';
import { KiotVietError } from '../src/errors.js';
import { fakeFetch, type FakeResponse } from './helpers/fake-fetch.js';
import { rawProduct, rawOrder } from './helpers/builders.js';

const TOKEN: FakeResponse = { json: { access_token: 'TKN', expires_in: 86400 } };
const fixture = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url), 'utf8')).body;

function setup(responses: FakeResponse[], extra: Partial<KiotVietClientOptions> = {}) {
  const f = fakeFetch([TOKEN, ...responses]);
  const client = createKiotVietClient({
    clientId: 'cid',
    clientSecret: 'secret-xyz',
    retailer: 'shop1',
    fetch: f.fetch,
    sleep: async () => {},
    maxRetries: 0,
    ...extra,
  });
  const api = () => f.calls.slice(1).map((c) => new URL(c.url));
  return { client, calls: f.calls, api };
}

async function all<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

describe('createKiotVietClient config', () => {
  it.each(['clientId', 'clientSecret', 'retailer'] as const)('rejects missing %s', (k) => {
    const o = { clientId: 'a', clientSecret: 'b', retailer: 'c', [k]: '' };
    try {
      createKiotVietClient(o);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(KiotVietError);
      expect((e as KiotVietError).kind).toBe('config');
    }
  });
  it('exposes retailer', () => {
    expect(setup([]).client.retailer).toBe('shop1');
  });
});

describe('iterateProducts', () => {
  it('sends the expected query and collects failures', async () => {
    const { client, api, calls } = setup([
      { json: { total: 2, pageSize: 100, removedIds: [9], data: [rawProduct(), { id: 55, name: 'no code' }] } },
    ]);
    const since = new Date('2026-12-15T03:43:23Z');
    const pages = await all(client.iterateProducts({ modifiedSince: since, includeRemoved: true }));
    expect(calls).toHaveLength(2);
    const u = api()[0]!;
    expect(u.pathname).toBe('/products');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      includeInventory: 'true',
      includeRemoveIds: 'true',
      lastModifiedFrom: '2026-12-15T10:43:23',
      orderBy: 'modifiedDate',
      orderDirection: 'Asc',
      pageSize: '100',
      currentItem: '0',
    });
    expect(pages).toHaveLength(1);
    expect(pages[0]!.items).toHaveLength(1);
    expect(pages[0]!.items[0]!.code).toBe('SP001');
    expect(pages[0]!.failures).toHaveLength(1);
    expect(pages[0]!.failures[0]!.id).toBe(55);
    expect(pages[0]!.removedIds).toEqual([9]);
    expect(pages[0]!.total).toBe(2);
  });

  it('omits includeRemoveIds by default and forwards warnings', async () => {
    const warnings: unknown[] = [];
    const { client, api } = setup(
      [{ json: { total: 1, data: [rawProduct({ basePrice: 100.5 })] } }],
      { onWarning: (w) => warnings.push(w) },
    );
    await all(client.iterateProducts());
    expect(api()[0]!.searchParams.has('includeRemoveIds')).toBe(false);
    expect(api()[0]!.searchParams.has('lastModifiedFrom')).toBe(false);
    expect(warnings.length).toBeGreaterThan(0);
  });
});

describe('other iterators', () => {
  it('iterateSaleChannels uses /salechannel without includeRemoveIds', async () => {
    const { client, api } = setup([{ json: fixture('sale-channels') }]);
    const pages = await all(client.iterateSaleChannels({ includeRemoved: true }));
    expect(api()[0]!.pathname).toBe('/salechannel');
    expect(api()[0]!.searchParams.has('includeRemoveIds')).toBe(false);
    expect(pages[0]!.items.length).toBeGreaterThan(0);
  });
  it('iterateBankAccounts uses /BankAccounts', async () => {
    const { client, api } = setup([{ json: fixture('bank-accounts') }]);
    await all(client.iterateBankAccounts());
    expect(api()[0]!.pathname).toBe('/BankAccounts');
  });
  it('iterateBranches and iterateUsers use their paths', async () => {
    const { client, api } = setup([{ json: fixture('branches') }, { json: fixture('users') }]);
    const b = await all(client.iterateBranches());
    const u = await all(client.iterateUsers());
    expect(api().map((x) => x.pathname)).toEqual(['/branches', '/users']);
    expect(b[0]!.failures).toEqual([]);
    expect(u[0]!.failures).toEqual([]);
  });
});

describe('settings and taxes', () => {
  it('getSettings maps the PascalCase fixture', async () => {
    const { client, api } = setup([{ json: fixture('settings') }]);
    expect(await client.getSettings()).toEqual({
      allowOrderWhenOutOfStock: true,
      allowSellWhenOrderOutOfStock: true,
      allowSellWhenOutOfStock: true,
      manageCustomerByBranch: false,
    });
    expect(api()[0]!.pathname).toBe('/settings');
  });
  it('listTaxes uses /tax and maps fields', async () => {
    const body = fixture('taxes-alt-tax');
    const { client, api } = setup([{ json: body }]);
    const taxes = await client.listTaxes();
    expect(api()[0]!.pathname).toBe('/tax');
    expect(taxes).toHaveLength(body.data.length);
    expect(taxes[0]).toEqual({ taxId: 1, name: 'VAT 0%', rate: 0, method: 'deduction' });
    expect(taxes.find((t) => t.taxId === 5)).toEqual({ taxId: 5, name: expect.any(String), rate: null, method: 'deduction' });
    expect(taxes.find((t) => t.taxId === 64)?.method).toBe('direct');
  });
  it('listTaxes returns null method for unknown types', async () => {
    const { client } = setup([{ json: { data: [{ id: 1, name: 'X', type: 99, typeName: '???' }] } }]);
    expect(await client.listTaxes()).toEqual([{ taxId: 1, name: 'X', rate: null, method: null }]);
  });
});

describe('detail getters', () => {
  it('getProduct accepts a bare object and a {data} wrapper', async () => {
    const { client, api } = setup([{ json: rawProduct() }, { json: { data: rawProduct({ id: 1002, code: 'SP2' }) } }]);
    expect((await client.getProduct(1001)).id).toBe(1001);
    expect((await client.getProduct(1002)).code).toBe('SP2');
    expect(api()[0]!.pathname).toBe('/products/1001');
  });
  it('getProductByCode returns null on 404 and encodes the code', async () => {
    const { client, api } = setup([{ status: 404, json: 404 }, { json: rawProduct() }]);
    expect(await client.getProductByCode('X')).toBeNull();
    await client.getProductByCode('A/B C');
    expect(api()[0]!.pathname).toBe('/products/code/X');
    expect(api()[1]!.pathname).toBe('/products/code/A%2FB%20C');
  });
  it('getProductByCode rethrows non-404 errors', async () => {
    const { client } = setup([{ status: 403, json: 'no' }]);
    await expect(client.getProductByCode('X')).rejects.toMatchObject({ kind: 'forbidden' });
  });
  it('getOrder / getOrderByCode', async () => {
    const { client, api } = setup([{ json: rawOrder() }, { status: 404, json: 404 }]);
    expect((await client.getOrder(3001)).id).toBe(3001);
    expect(await client.getOrderByCode('NOPE')).toBeNull();
    expect(api().map((u) => u.pathname)).toEqual(['/orders/3001', '/orders/code/NOPE']);
  });
  it('getCustomer unwraps data', async () => {
    const { client, api } = setup([{ json: { message: 'ok', data: { id: 2001, code: 'KH001', name: 'A' } } }]);
    expect((await client.getCustomer(2001)).code).toBe('KH001');
    expect(api()[0]!.pathname).toBe('/customers/2001');
  });
  it('non-object detail payload throws payload error', async () => {
    const { client } = setup([{ json: 'weird' }]);
    await expect(client.getProduct(1)).rejects.toMatchObject({ kind: 'payload' });
  });
});

describe('orders and invoices', () => {
  it('listOrders sends the filters', async () => {
    const { client, api } = setup([{ json: { total: 1, data: [rawOrder()] } }]);
    const pages = await all(
      client.listOrders({ modifiedSince: new Date('2026-12-15T03:43:23Z'), toDate: new Date('2026-12-16T00:00:00Z'), status: [1, 4] }),
    );
    const u = api()[0]!;
    expect(u.pathname).toBe('/orders');
    expect(u.searchParams.get('lastModifiedFrom')).toBe('2026-12-15T10:43:23');
    expect(u.searchParams.get('toDate')).toBe('2026-12-16T07:00:00');
    expect(u.searchParams.getAll('status')).toEqual(['1', '4']);
    expect(pages[0]!.items).toHaveLength(1);
  });
  it('listInvoicesByOrder walks all pages', async () => {
    const inv = fixture('invoices-page').data;
    const first = Array.from({ length: 100 }, (_, i) => ({ ...inv[0], id: 1000 + i, code: `HD${i}` }));
    const { client, api } = setup([
      { json: { total: 101, pageSize: 100, data: first } },
      { json: { total: 101, pageSize: 100, data: [{ ...inv[1], id: 5000, code: 'HDX' }] } },
    ]);
    const list = await client.listInvoicesByOrder(55);
    expect(list).toHaveLength(101);
    expect(api().map((u) => u.pathname)).toEqual(['/invoices', '/invoices']);
    expect(api()[0]!.searchParams.get('orderId')).toBe('55');
    expect(api()[1]!.searchParams.get('currentItem')).toBe('100');
  });
  it('getInvoiceByCode 404 → null; getInvoice parses', async () => {
    const inv = fixture('invoices-page').data[0];
    const { client } = setup([{ status: 404, json: 404 }, { json: inv }]);
    expect(await client.getInvoiceByCode('X')).toBeNull();
    expect((await client.getInvoice(inv.id)).code).toBe(inv.code);
  });
});

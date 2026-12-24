import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createKiotVietClient, type KiotVietClientOptions } from '../src/client.js';
import { buildCustomerBody, validateCustomerInput, type CustomerInput } from '../src/customers.js';
import { KiotVietError } from '../src/errors.js';
import { fakeFetch, type FakeResponse } from './helpers/fake-fetch.js';
import { rawCustomer } from './helpers/builders.js';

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
  const api = () => f.calls.slice(1);
  return { client, api };
}

function kind(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof KiotVietError ? e.kind : 'other';
  }
  return undefined;
}

async function kindAsync(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return e instanceof KiotVietError ? e.kind : 'other';
  }
  return undefined;
}

async function kindAsync2(p: Promise<unknown>): Promise<KiotVietError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof KiotVietError) return e;
    throw e;
  }
  throw new Error('expected rejection');
}

const org: CustomerInput = {
  name: 'A',
  phone: '+84912345678',
  gender: 'female',
  einvoice: { buyerType: 'organization', organization: 'Cty', taxCode: '0101', address: 'HN', email: 'a@x.vn' },
};

describe('buildCustomerBody', () => {
  it('maps the documented fields and omits undefined', () => {
    const b = buildCustomerBody(org);
    expect(b).toEqual({
      name: 'A',
      contactNumber: '0912345678',
      gender: false,
      type: 1,
      organization: 'Cty',
      taxCode: '0101',
      addressEInvoice: 'HN',
      emailEInvoice: 'a@x.vn',
    });
    expect(Object.values(b).includes(undefined)).toBe(false);
  });
  it('maps the remaining fields; branchId stays a plain number', () => {
    const b = buildCustomerBody({
      name: 'B',
      note: 'n',
      branchId: 3,
      einvoice: {
        buyerType: 'individual',
        idNumber: '0123',
        buyerName: 'Bn',
        displayName: 'Dn',
        bankAccount: '111',
        bankName: 'VCB',
        budgetCode: 'bc',
        administrativeAreaId: 5,
        phone: '84987654321',
      },
    });
    expect(b).toMatchObject({
      comments: 'n',
      branchId: 3,
      type: 0,
      passportNumber: '0123',
      buyerNameEInvoice: 'Bn',
      nameEInvoice: 'Dn',
      bankNumberEinv: '111',
      bankNameEinv: 'VCB',
      budgetCodeEInvoice: 'bc',
      administrativeAreaIdEInvoice: 5,
      contactNumberEInvoice: '0987654321',
    });
  });
  it('omits nameEInvoice when displayName is not given', () => {
    expect('nameEInvoice' in buildCustomerBody({ name: 'B', einvoice: { buyerType: 'individual', buyerName: 'Bn' } })).toBe(false);
  });
});

describe('validateCustomerInput', () => {
  it('rejects incomplete organizations', () => {
    for (const k of ['organization', 'taxCode', 'address'] as const) {
      const e = { ...org.einvoice!, [k]: undefined };
      expect(kind(() => validateCustomerInput({ ...org, einvoice: e }, 'create'))).toBe('validation');
    }
  });
  it('rejects 51-char tax code, empty name on create, bad phone', () => {
    expect(kind(() => validateCustomerInput({ ...org, einvoice: { ...org.einvoice!, taxCode: '1'.repeat(51) } }, 'create'))).toBe('validation');
    expect(kind(() => validateCustomerInput({ name: ' ' }, 'create'))).toBe('validation');
    expect(kind(() => validateCustomerInput({ name: 'A', phone: 'abc' }, 'create'))).toBe('validation');
  });
  it('accepts a valid org and a partial update', () => {
    expect(kind(() => validateCustomerInput(org, 'create'))).toBeUndefined();
    expect(kind(() => validateCustomerInput({}, 'update'))).toBeUndefined();
  });
});

describe('findCustomers', () => {
  it('queries 0-prefixed phone and filters partial matches client-side', async () => {
    const { client, api } = setup([
      { json: { total: 2, pageSize: 100, data: [rawCustomer({ id: 1, contactNumber: '0912345678' }), rawCustomer({ id: 2, contactNumber: '09123456789' })] } },
    ]);
    const r = await client.findCustomers({ phone: '+84912345678' });
    expect(r.map((c) => c.id)).toEqual([1]);
    expect(api()).toHaveLength(1);
    expect(new URL(api()[0]!.url).searchParams.get('contactNumber')).toBe('0912345678');
  });
  it('rejects an invalid phone without calling the API', async () => {
    const { client, api } = setup([]);
    expect(await kindAsync(client.findCustomers({ phone: 'abc' }))).toBe('validation');
    expect(api()).toHaveLength(0);
  });
  it('looks up by code', async () => {
    const { client, api } = setup([{ json: { total: 1, pageSize: 100, data: [rawCustomer({ id: 9, code: 'KH01' })] } }]);
    const r = await client.findCustomers({ code: 'KH01' });
    expect(r).toHaveLength(1);
    expect(api()).toHaveLength(1);
    const u = new URL(api()[0]!.url);
    expect(u.pathname).toBe('/customers');
    expect(u.searchParams.get('code')).toBe('KH01');
  });
  it('code lookup is exact: KH0001 does not match KH00010', async () => {
    const { client } = setup([
      { json: { total: 2, pageSize: 100, data: [rawCustomer({ id: 1, code: 'KH0001' }), rawCustomer({ id: 2, code: 'KH00010' })] } },
    ]);
    const r = await client.findCustomers({ code: ' KH0001 ' });
    expect(r.map((c) => c.id)).toEqual([1]);
  });
  it('reads the live fixture', async () => {
    const { client } = setup([{ json: fixture('customers-by-phone-full') }]);
    const r = await client.findCustomers({ phone: '0900000002' });
    expect(r).toHaveLength(1);
  });
});

describe('createCustomer', () => {
  it('POSTs the body with a numeric branchId from defaults and reads the { data } wrapper', async () => {
    const { client, api } = setup([{ json: fixture('customer-create-org-branch-number') }], { defaults: { branchId: 3 } });
    const c = await client.createCustomer(org);
    expect(c.id).toBeGreaterThan(0);
    expect(api()).toHaveLength(1);
    expect(api()[0]!.init.method).toBe('POST');
    expect(new URL(api()[0]!.url).pathname).toBe('/customers');
    expect(api()[0]!.body).toMatchObject({ name: 'A', contactNumber: '0912345678', branchId: 3, type: 1 });
  });
  it('input.branchId wins over defaults and a bare object is accepted', async () => {
    const { client, api } = setup([{ json: rawCustomer({ id: 5 }) }], { defaults: { branchId: 3 } });
    const c = await client.createCustomer({ name: 'A', branchId: 8 });
    expect(c.id).toBe(5);
    expect((api()[0]!.body as Record<string, unknown>).branchId).toBe(8);
  });
  it('any failure after a successful POST is uncertain with a whitelisted raw', async () => {
    const { client, api } = setup([{ json: { id: 'x', code: 'KH9', name: 'Secret Name', contactNumber: '0900000000' } }]);
    const e = await kindAsync2(client.createCustomer({ name: 'A', branchId: 1 }));
    expect(e.kind).toBe('uncertain');
    expect(e.raw).toEqual({ id: 'x', code: 'KH9' });
    expect(api()).toHaveLength(1);
  });
  it('requires a branch and valid input with zero requests', async () => {
    const { client, api } = setup([]);
    expect(await kindAsync(client.createCustomer({ name: 'A' }))).toBe('validation');
    expect(await kindAsync(client.createCustomer({ name: '', branchId: 1 }))).toBe('validation');
    expect(api()).toHaveLength(0);
  });
});

describe('updateCustomer', () => {
  const upd = JSON.parse(readFileSync(new URL('./fixtures/customer-update-einvoice.json', import.meta.url), 'utf8')).update;
  const orgCur = () =>
    rawCustomer({ id: 7, code: 'C7', name: 'Org', contactNumber: '0911111111', type: 1, organization: 'Cty', taxCode: '0101', addressEInvoice: 'HN' });

  it('re-sends the current e-invoice fields under the change, then re-reads', async () => {
    const after = { ...orgCur(), emailEInvoice: 'user1@example.com' };
    const { client, api } = setup([{ json: orgCur() }, { json: upd.body }, { json: after }]);
    const r = await client.updateCustomer(7, { einvoice: { email: 'user1@example.com' } });
    expect(api()).toHaveLength(3);
    expect(api()[0]!.init.method ?? 'GET').toBe('GET');
    expect(new URL(api()[0]!.url).pathname).toBe('/customers/7');
    expect(api()[1]!.init.method).toBe('PUT');
    expect(new URL(api()[1]!.url).pathname).toBe('/customers/7');
    expect(api()[1]!.body).toEqual({
      code: 'C7', name: 'Org', contactNumber: '0911111111', type: 1, organization: 'Cty', taxCode: '0101', addressEInvoice: 'HN',
      emailEInvoice: 'user1@example.com',
    });
    expect(api()[2]!.init.method ?? 'GET').toBe('GET');
    expect(r.einvoice.email).toBe('user1@example.com');
  });

  it('re-sends the current nameEInvoice (display name) too', async () => {
    const cur = rawCustomer({ id: 8, code: 'C8', name: 'P', type: 0, buyerNameEInvoice: 'Bn', nameEInvoice: 'Dn' });
    const { client, api } = setup([{ json: cur }, { json: upd.body }, { json: { ...cur, addressEInvoice: 'HN' } }]);
    await client.updateCustomer(8, { einvoice: { address: 'HN' } });
    expect(api()[1]!.body).toMatchObject({ buyerNameEInvoice: 'Bn', nameEInvoice: 'Dn', addressEInvoice: 'HN' });
  });
  it('warns einvoice_field_mismatch (field names only) when the re-read differs', async () => {
    const seen: { code: string; detail: string }[] = [];
    const wiped = { ...orgCur(), organization: null, taxCode: null, emailEInvoice: 'user1@example.com' };
    const { client } = setup([{ json: orgCur() }, { json: upd.body }, { json: wiped }], { onWarning: (w) => seen.push(w) });
    const r = await client.updateCustomer(7, { einvoice: { email: 'user1@example.com' } });
    expect(r.organization).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.code).toBe('einvoice_field_mismatch');
    expect(seen[0]!.detail).toContain('organization, taxCode');
    expect(seen[0]!.detail).not.toContain('Cty');
    expect(seen[0]!.detail).not.toContain('0101');
  });
  it('no warning when the re-read matches', async () => {
    const seen: string[] = [];
    const { client } = setup([{ json: orgCur() }, { json: upd.body }, { json: { ...orgCur(), emailEInvoice: 'user1@example.com' } }], {
      onWarning: (w) => seen.push(w.code),
    });
    await client.updateCustomer(7, { einvoice: { email: 'user1@example.com' } });
    expect(seen).toEqual([]);
  });
  it('body key set matches the live-verified shape for a customer without e-invoice data', async () => {
    const { client, api } = setup([{ json: rawCustomer({ id: 7, type: null }) }, { json: upd.body }, { json: upd.body }]);
    await client.updateCustomer(7, { einvoice: { email: 'user1@example.com' } });
    expect(Object.keys(api()[1]!.body as object).sort()).toEqual(Object.keys(upd._requestBody).sort());
  });
  it('the caller wins over the current buyerType', async () => {
    const { client, api } = setup([{ json: orgCur() }, { json: upd.body }, { json: upd.body }]);
    await client.updateCustomer(7, { einvoice: { buyerType: 'individual' } });
    expect((api()[1]!.body as Record<string, unknown>).type).toBe(0);
  });
  it('requires organization fields on the merged record', async () => {
    const { client, api } = setup([{ json: rawCustomer({ id: 7 }) }]);
    expect(await kindAsync(client.updateCustomer(7, { einvoice: { buyerType: 'organization' } }))).toBe('validation');
    expect(api()).toHaveLength(1);
  });
  it('rejects empty input and bad ids with zero requests', async () => {
    const { client, api } = setup([]);
    expect(await kindAsync(client.updateCustomer(7, {}))).toBe('validation');
    for (const id of [0, -1, 1.5]) expect(await kindAsync(client.updateCustomer(id, { name: 'X' }))).toBe('validation');
    expect(api()).toHaveLength(0);
  });
});

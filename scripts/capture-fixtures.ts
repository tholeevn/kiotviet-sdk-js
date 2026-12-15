// Captures redacted API fixtures from a KiotViet TEST store.
//   Read-only:   KIOTVIET_CLIENT_ID=... KIOTVIET_CLIENT_SECRET=... KIOTVIET_RETAILER=... npx tsx scripts/capture-fixtures.ts
//   With writes: add KIOTVIET_ALLOW_WRITES=1 KIOTVIET_CONFIRM_RETAILER=<same as KIOTVIET_RETAILER>
// Writes touch only /customers and /orders. Every call goes through createHttp, which also
// refuses writes to /invoices, /payments and /einvoices.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTokenProvider, fetchAccessToken, type TokenProvider } from '../src/auth.js';
import { KiotVietError } from '../src/errors.js';
import { createHttp, type Query } from '../src/http.js';
import { formatKvTime } from '../src/time.js';
import { redact } from './redact.js';

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures');
const DAY_MS = 86_400_000;

type Rec = Record<string, any>;
type Seen = { status: number | null; headers: string[] };
type Out = { ok: boolean; body: any; fixture: Rec };

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing env var ${name}`);
    process.exit(1);
  }
  return v;
}

/** fetch wrapper remembering the status and response header NAMES (never values) of the latest response. */
function recordingFetch(): { fetch: typeof fetch; last: Seen } {
  const last: Seen = { status: null, headers: [] };
  const f: typeof fetch = async (input, init) => {
    last.status = null;
    last.headers = [];
    const res = await fetch(input, init);
    last.status = res.status;
    last.headers = [...res.headers.keys()].sort();
    return res;
  };
  return { fetch: f, last };
}

function asRec(v: unknown): Rec {
  return v && typeof v === 'object' ? (v as Rec) : {};
}
function listOf(v: unknown): Rec[] {
  const d = Array.isArray(v) ? v : asRec(v).data;
  return Array.isArray(d) ? (d as Rec[]) : [];
}
function idOf(v: unknown): number | undefined {
  const r = asRec(v);
  const id = r.id ?? asRec(r.data).id;
  return typeof id === 'number' ? id : undefined;
}
function errorBody(e: unknown): Rec {
  if (e instanceof KiotVietError) {
    return { kind: e.kind, httpStatus: e.httpStatus, endpoint: e.endpoint, message: e.message, raw: e.raw };
  }
  return { kind: 'unknown', message: e instanceof Error ? e.message : String(e) };
}

/** Customer fixtures: blank every `name` key at any depth, whatever other fields the object has. */
function redactAllNames(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(redactAllNames);
  if (v && typeof v === 'object') {
    const out: Rec = {};
    for (const [k, val] of Object.entries(v)) out[k] = k.toLowerCase() === 'name' && val ? '<redacted>' : redactAllNames(val);
    return out;
  }
  return v;
}

/** Query as written to fixtures: Date values formatted the way they go on the wire. */
function queryForFixture(q: Query | undefined): Rec | null {
  if (!q) return null;
  const out: Rec = {};
  for (const [k, v] of Object.entries(q)) out[k] = v instanceof Date ? formatKvTime(v) : v;
  return out;
}

function badTokenProvider(): TokenProvider {
  return { getToken: async () => 'invalid', invalidate: () => undefined, secrets: () => [] };
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  const clientId = need('KIOTVIET_CLIENT_ID');
  const clientSecret = need('KIOTVIET_CLIENT_SECRET');
  const retailer = need('KIOTVIET_RETAILER');
  const writesRequested = process.env.KIOTVIET_ALLOW_WRITES === '1';
  const confirmed = process.env.KIOTVIET_CONFIRM_RETAILER === retailer;

  mkdirSync(FIXTURE_DIR, { recursive: true });
  const written: string[] = [];
  const save = (name: string, content: unknown): void => {
    const c = /^customers?-/.test(name) ? redactAllNames(content) : content;
    writeFileSync(join(FIXTURE_DIR, `${name}.json`), JSON.stringify(redact(c), null, 2) + '\n');
    written.push(`${name}.json`);
  };

  const rec = recordingFetch();
  const tokens = createTokenProvider({ clientId, clientSecret });
  const http = createHttp({ tokens, retailer, fetch: rec.fetch });

  /** Runs one call and builds its fixture (errors are content, never thrown). Does not save. */
  async function run(query: Query | undefined, call: () => Promise<unknown>, reqBody?: unknown): Promise<Out> {
    rec.last.status = null;
    rec.last.headers = [];
    let ok = true;
    let body: unknown;
    let error: Rec | undefined;
    try {
      body = await call();
    } catch (e) {
      ok = false;
      error = errorBody(e);
    }
    const fixture: Rec = {
      _http: error ? (error.httpStatus ?? null) : rec.last.status,
      _query: queryForFixture(query),
      _headers: [...rec.last.headers],
    };
    if (reqBody !== undefined) fixture._requestBody = reqBody;
    if (error) fixture.error = error;
    else fixture.body = body;
    return { ok, body, fixture };
  }
  async function cap(name: string, query: Query | undefined, call: () => Promise<unknown>, reqBody?: unknown): Promise<Out> {
    const o = await run(query, call, reqBody);
    save(name, o.fixture);
    return o;
  }
  const get = (name: string, path: string, query?: Query): Promise<Out> => cap(name, query, () => http.get(path, query));

  // ---------- read-only ----------
  const settings = await get('settings', '/settings');
  const taxes = await get('taxes', '/tax/detail');
  const taxesAlt1 = await get('taxes-alt-taxes', '/taxes');
  const taxesAlt2 = await get('taxes-alt-tax', '/tax');
  const branches = await get('branches', '/branches');
  await get('users', '/users', { pageSize: 3 });
  await get('sale-channels', '/salechannel');
  await get('bank-accounts', '/BankAccounts', { pageSize: 3 });

  await get('products-page', '/products', { pageSize: 3, includeInventory: true });
  await get('products-recent', '/products', { orderBy: 'modifiedDate', orderDirection: 'Desc', pageSize: 3 });
  await get('products-modified', '/products', {
    lastModifiedFrom: new Date(Date.now() - 7 * DAY_MS),
    includeRemoveIds: true,
    pageSize: 3,
  });

  const t0 = Date.now();
  const big = await run({ pageSize: 100 }, () => http.get('/products', { pageSize: 100 }));
  const bigList = listOf(big.body);
  save('products-pagesize-100', {
    _http: big.fixture._http,
    _query: { pageSize: 100 },
    _headers: big.fixture._headers,
    count: bigList.length,
    total: asRec(big.body).total ?? null,
    ms: Date.now() - t0,
  });

  const detailSrc = bigList.find((p) => p.masterUnitId != null || p.masterProductId != null) ?? bigList[0];
  if (detailSrc && typeof detailSrc.id === 'number') await get('product-detail', `/products/${detailSrc.id}`);

  await get('customers-page', '/customers', { pageSize: 3 });
  const ordersPage = await get('orders-page', '/orders', {
    pageSize: 10,
    includeOrderDelivery: true,
    includePayment: true,
  });
  const invoices = await get('invoices-page', '/invoices', { pageSize: 5 });
  const invWithOrder = listOf(invoices.body).find((i) => typeof i.orderId === 'number');
  if (invWithOrder) await get('invoices-by-order', '/invoices', { orderId: invWithOrder.orderId });

  const bad = createHttp({ tokens: badTokenProvider(), retailer, fetch: rec.fetch });
  await cap('bad-token', { pageSize: 1 }, () => bad.get('/products', { pageSize: 1 }));
  {
    const tokRec = recordingFetch();
    const fixture: Rec = { _http: null, _query: null };
    try {
      fixture.body = await fetchAccessToken({ clientId, clientSecret: 'wrong-secret-for-test', fetch: tokRec.fetch });
    } catch (e) {
      fixture.error = errorBody(e);
    }
    fixture._http = tokRec.last.status ?? fixture.error?.httpStatus ?? null;
    fixture._headers = tokRec.last.headers;
    save('token-error', fixture);
  }

  // ---------- writes: orders and customers only ----------
  if (!writesRequested) {
    console.log('Read-only run. For writes set KIOTVIET_ALLOW_WRITES=1 and KIOTVIET_CONFIRM_RETAILER=<retailer>.');
  } else if (!confirmed) {
    console.log('Writes skipped: KIOTVIET_CONFIRM_RETAILER must equal KIOTVIET_RETAILER exactly.');
  } else if (!settings.ok || !ordersPage.ok) {
    console.log('Writes skipped: /settings or /orders is not readable, ordering may not be enabled on this store.');
  } else {
    const branchId = listOf(branches.body)[0]?.id;
    const taxId = [taxes, taxesAlt1, taxesAlt2].map((t) => listOf(t.body)[0]?.taxId).find((x) => typeof x === 'number');
    const settingsBody = asRec(settings.body);
    const allowOrderWhenOutStock = settingsBody.AllowOrderWhenOutStock === true;
    // Read-only product scan: up to 3 pages of 100 with inventory, to find something orderable.
    const scanned: Rec[] = [];
    for (let page = 0; page < 3; page++) {
      try {
        const r = await http.get('/products', { pageSize: 100, currentItem: page * 100, includeInventory: true });
        const items = listOf(r);
        scanned.push(...items);
        if (items.length < 100) break;
      } catch {
        break;
      }
    }
    const onHandIn = (p: Rec, branch: number): number => {
      const inv = Array.isArray(p.inventories) ? (p.inventories as Rec[]).find((i) => i.branchId === branch) : undefined;
      return typeof inv?.onHand === 'number' ? inv.onHand : 0;
    };
    const sellable = scanned.filter((p) => p.allowsSale === true && typeof p.id === 'number');
    const anyStock = scanned.some((p) => Array.isArray(p.inventories) && (p.inventories as Rec[]).some((i) => typeof i.onHand === 'number' && i.onHand > 0));
    if (typeof branchId !== 'number' || sellable.length === 0) {
      console.log('Writes skipped: need at least one branch and one sellable product.');
    } else {
      const stocked = sellable
        .filter((p) => typeof p.basePrice === 'number' && p.basePrice > 0 && onHandIn(p, branchId) > 0)
        .sort((a, b) => a.basePrice - b.basePrice)[0];
      const product: Rec = stocked ?? sellable[0]!;
      const price: number = stocked ? stocked.basePrice : 10000;
      save('product-pick', {
        rule: stocked ? 'allowsSale+basePrice>0+onHand>0 in first branch' : 'fallback: any allowsSale product, price 10000',
        productId: product.id,
        onHand: onHandIn(product, branchId),
        basePrice: typeof product.basePrice === 'number' ? product.basePrice : null,
      });
      const canOrder = allowOrderWhenOutStock || anyStock;
      const created: Array<{ n: number; id: number }> = [];
      try {
        await writePhase(branchId, taxId, product, price, canOrder);
      } finally {
        await cleanup();
      }

      async function writePhase(branch: number, tax: number | undefined, prod: Rec, price: number, canOrder: boolean): Promise<void> {
        const ts = Date.now();
        const phone = `0900${String(ts).slice(-6)}`;

        // customers
        const cBody = { code: `HLTEST-C-${ts}`, name: 'Khach thu HL', contactNumber: phone };
        const c = await createCustomer('customer-create', cBody, branch);
        const orgBody = {
          code: `HLTEST-C-${ts}-O`,
          name: 'Cong ty thu HL',
          type: 1,
          organization: 'Cong ty thu HL',
          taxCode: '0000000000',
          addressEInvoice: 'Dia chi thu',
        };
        await createCustomer('customer-create-org', orgBody, branch);

        const custId = idOf(c.body);
        if (custId !== undefined) {
          const upBody = { ...cBody, emailEInvoice: 'user1@example.com' };
          const up = await run(undefined, () => http.put(`/customers/${custId}`, upBody), upBody);
          const after = await run(undefined, () => http.get(`/customers/${custId}`));
          save('customer-update-einvoice', { update: up.fixture, get: after.fixture });
        } else {
          save('customer-update-einvoice', { skipped: 'customer-create did not return an id' });
        }
        const phoneVariants: Array<[string, string]> = [
          ['full', phone],
          ['partial', phone.slice(-6)],
          ['84', `84${phone.slice(1)}`],
        ];
        for (const [label, value] of phoneVariants) await get(`customers-by-phone-${label}`, '/customers', { contactNumber: value });

        if (!canOrder) {
          console.log(
            'Writes skipped: no orderable product. Enable "Cho phép đặt hàng khi hết tồn kho" or stock one priced product on the test store, then rerun.',
          );
          return;
        }

        // orders
        const line = { productId: prod.id, productCode: prod.code, quantity: 1, price };
        const customer = custId !== undefined ? { customer: { id: custId } } : {};
        const base = (n: number): Rec => ({
          branchId: branch,
          makeInvoice: false,
          ...customer,
          orderDetails: [line],
          description: `[HL:HLTEST-${ts}-${n}] thu`,
        });
        const variants: Array<[number, string, Rec]> = [[1, 'order-create-min', base(1)]];
        const noBranch = base(2);
        delete noBranch.branchId;
        variants.push([2, 'order-error-no-branch', noBranch]);
        variants.push([3, 'order-error-bad-product', { ...base(3), orderDetails: [{ ...line, productId: 1, productCode: undefined }] }]);
        if (custId !== undefined) {
          variants.push([4, 'order-create-customer-code', { ...base(4), customer: { code: cBody.code } }]);
        } else {
          save('order-create-customer-code', { skipped: 'customer-create did not return an id, so no customer code is available' });
        }
        variants.push([5, 'order-create-discount', { ...base(5), discount: 2000, orderDetails: [{ ...line, discount: 1000 }] }]);
        if (typeof tax === 'number') {
          variants.push([6, 'order-create-tax', { ...base(6), orderDetails: [{ ...line, OrderDetailTaxs: [{ taxId: tax }] }] }]);
        } else {
          save('order-create-tax', { skipped: 'taxes fixture had no taxId' });
        }
        variants.push([
          7,
          'order-create-delivery',
          {
            ...base(7),
            orderDelivery: { receiver: 'Nguoi nhan thu', contactNumber: '0900000099', address: 'Dia chi giao thu', price: 30000 },
          },
        ]);
        const head = `[HL:HLTEST-${ts}-8] `;
        variants.push([8, 'order-create-longdesc', { ...base(8), description: head + 'x'.repeat(300 - head.length) }]);

        for (const [n, name, body] of variants) {
          const o = await cap(name, undefined, () => http.post('/orders', body), body);
          const id = o.ok ? idOf(o.body) : undefined;
          if (id !== undefined) created.push({ n, id });
        }

        for (const { n, id } of created) {
          await get(`order-${n}-detail`, `/orders/${id}`);
          await get(`order-${n}-invoices`, '/invoices', { orderId: id });
        }
        await get('orders-since', '/orders', { lastModifiedFrom: new Date(startedAt - 5 * 60_000), pageSize: 50 });

        for (const { n, id } of created) {
          await cap(`order-${n}-delete`, { IsVoidPayment: false }, () => http.delete(`/orders/${id}`, { IsVoidPayment: false }));
        }
        const first = created.find((x) => x.n === 1);
        if (first) {
          await cap('order-delete-again', { IsVoidPayment: false }, () =>
            http.delete(`/orders/${first.id}`, { IsVoidPayment: false }),
          );
          await get('order-after-delete', `/orders/${first.id}`);
        }
      }

      /** branchId as int[] (docs); if the store still says branch is missing (420), resend once as a number. */
      async function createCustomer(name: string, body: Rec, branch: number): Promise<Out> {
        const first = { ...body, branchId: [branch] };
        const a = await cap(name, undefined, () => http.post('/customers', first), first);
        const err = a.fixture.error as Rec | undefined;
        if (!(err && err.httpStatus === 420 && /chi nhánh/i.test(String(err.message ?? '')))) return a;
        const second = { ...body, branchId: branch };
        const b = await cap(`${name}-branch-number`, undefined, () => http.post('/customers', second), second);
        return b.ok ? b : a;
      }

      async function cleanup(): Promise<void> {
        let removed = 0;
        try {
          const list = await http.get('/orders', { lastModifiedFrom: new Date(Date.now() - 7 * DAY_MS), pageSize: 100 });
          for (const o of listOf(list)) {
            const open = o.status !== 4 && !/hủy|huỷ|huy|cancel/i.test(String(o.statusValue ?? ''));
            if (typeof o.id === 'number' && typeof o.description === 'string' && o.description.startsWith('[HL:HLTEST-') && open) {
              try {
                await http.delete(`/orders/${o.id}`, { IsVoidPayment: false });
                removed++;
              } catch {
                // best effort
              }
            }
          }
        } catch {
          // best effort
        }
        console.log(`Cleanup: removed ${removed} leftover test order(s).`);
      }
    }
  }

  console.log(written.join('\n'));
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'capture failed');
  process.exit(1);
});

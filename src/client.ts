import { buildCustomerBody, validateCustomerInput, validateMergedOrganization, type CustomerInput, type UpdateCustomerInput } from './customers.js';
import { buildInvoiceBody, validateInvoiceInput, type CreateInvoiceInput, type CreatedInvoice } from './invoices.js';
import { assertOrderId, buildOrderBody, summarizeInvoicing, validateOrderInput, validateReference, type CreateOrderInput, type CreatedOrder, type OrderInvoicing } from './orders.js';
import { createTokenProvider, type TokenCache } from './auth.js';
import { KiotVietError, KiotVietPayloadError } from './errors.js';
import { createHttp, type Query } from './http.js';
import { normalizeBankAccount, normalizeBranch, normalizeProduct, normalizeSaleChannel, normalizeUser } from './normalize/catalog.js';
import { toKvPhone, toPhoneE164 } from './normalize/common.js';
import { normalizeCustomer, normalizeInvoice, normalizeOrder } from './normalize/sales.js';
import { iteratePages } from './pages.js';
import type {
  KiotVietBankAccount,
  KiotVietBranch,
  KiotVietCustomer,
  KiotVietInvoice,
  KiotVietOrder,
  KiotVietProduct,
  KiotVietSaleChannel,
  KiotVietUser,
  KiotVietWarning,
  NormalizeContext,
} from './types.js';

export type Page<T> = {
  items: T[];
  failures: { id: number | null; reason: string }[];
  removedIds: number[];
  total: number | null;
};

export type IterateQuery = {
  modifiedSince?: Date;
  includeRemoved?: boolean;
  pageSize?: number;
  signal?: AbortSignal;
};

export type KiotVietClientOptions = {
  clientId: string;
  clientSecret: string;
  retailer: string;
  defaults?: { branchId?: number; soldById?: number; saleChannelId?: number };
  baseUrl?: string;
  tokenUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  getRateLimit?: { perHour: number };
  tokenCache?: TokenCache;
  fetch?: typeof fetch;
  now?: () => Date;
  onWarning?: (w: KiotVietWarning) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

export type KiotVietSettings = {
  allowOrderWhenOutOfStock: boolean;
  allowSellWhenOrderOutOfStock: boolean;
  allowSellWhenOutOfStock: boolean;
  manageCustomerByBranch: boolean;
};

export type KiotVietTax = { taxId: number; name: string; rate: number | null; method: 'deduction' | 'direct' | null };

export interface KiotVietClient {
  readonly retailer: string;
  getSettings(): Promise<KiotVietSettings>;
  listTaxes(): Promise<KiotVietTax[]>;
  iterateProducts(q?: IterateQuery): AsyncIterable<Page<KiotVietProduct>>;
  iterateBranches(q?: IterateQuery): AsyncIterable<Page<KiotVietBranch>>;
  iterateUsers(q?: IterateQuery): AsyncIterable<Page<KiotVietUser>>;
  iterateSaleChannels(q?: IterateQuery): AsyncIterable<Page<KiotVietSaleChannel>>;
  iterateBankAccounts(q?: IterateQuery): AsyncIterable<Page<KiotVietBankAccount>>;
  getProduct(id: number): Promise<KiotVietProduct>;
  getProductByCode(code: string): Promise<KiotVietProduct | null>;
  getCustomer(id: number): Promise<KiotVietCustomer>;
  getOrder(id: number): Promise<KiotVietOrder>;
  getOrderByCode(code: string): Promise<KiotVietOrder | null>;
  listOrders(q: {
    modifiedSince: Date;
    toDate?: Date;
    status?: number[];
    signal?: AbortSignal;
  }): AsyncIterable<Page<KiotVietOrder>>;
  getInvoice(id: number): Promise<KiotVietInvoice>;
  getInvoiceByCode(code: string): Promise<KiotVietInvoice | null>;
  listInvoicesByOrder(orderId: number): Promise<KiotVietInvoice[]>;
  findCustomers(q: { phone: string } | { code: string }): Promise<KiotVietCustomer[]>;
  createCustomer(input: CustomerInput): Promise<KiotVietCustomer>;
  updateCustomer(id: number, input: UpdateCustomerInput): Promise<KiotVietCustomer>;
  createOrder(input: CreateOrderInput): Promise<CreatedOrder>;
  findOrderByReference(reference: string, o: { since: Date }): Promise<KiotVietOrder[]>;
  /** Plain-sale invoice paid by transfer (the only invoice write this client makes). Uncertain after POST: look it up first. */
  createInvoice(input: CreateInvoiceInput): Promise<CreatedInvoice>;
  /** Live (not cancelled) invoices of one customer, purchased since `since`, whose description carries `[HL:<reference>]`. */
  findInvoiceByReference(reference: string, o: { since: Date; customerId: number }): Promise<KiotVietInvoice[]>;
  getOrderInvoicing(orderId: number): Promise<OrderInvoicing>;
  cancelOrder(id: number, o?: { voidPayments?: boolean }): Promise<{ alreadyCancelled: boolean }>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Detail endpoints return the object directly or wrapped in { data }. */
export function unwrap(body: unknown, path: string): unknown {
  if (isRecord(body) && body.id === undefined && isRecord(body.data)) return body.data;
  if (!isRecord(body)) {
    throw new KiotVietPayloadError(`GET ${path} returned a non-object body`, { endpoint: path, raw: body });
  }
  return body;
}

/** Whitelist copy of a write response (a bare record or { data }) so error `raw` never carries customer PII. */
function pickRaw(res: unknown, keys: string[]): Record<string, unknown> {
  const rec = isRecord(res) && res.id === undefined && isRecord(res.data) ? res.data : res;
  const out: Record<string, unknown> = {};
  if (isRecord(rec)) for (const k of keys) if (rec[k] !== undefined) out[k] = rec[k];
  return out;
}

function nonBlank(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v : undefined;
}

function rawId(raw: unknown): number | null {
  return isRecord(raw) && typeof raw.id === 'number' ? raw.id : null;
}

function bool(v: unknown): boolean {
  return v === true;
}

function taxMethod(type: unknown, typeName: unknown): 'deduction' | 'direct' | null {
  const name = typeof typeName === 'string' ? typeName.trim().toLowerCase() : '';
  if (name === 'khấu trừ') return 'deduction';
  if (name === 'trực tiếp') return 'direct';
  if (name === '') {
    if (type === 1) return 'deduction';
    if (type === 2) return 'direct';
  }
  return null;
}

export function createKiotVietClient(o: KiotVietClientOptions): KiotVietClient {
  for (const k of ['clientId', 'clientSecret', 'retailer'] as const) {
    if (typeof o[k] !== 'string' || o[k].trim() === '') {
      throw new KiotVietError(`createKiotVietClient: ${k} is required`, { kind: 'config' });
    }
  }
  const nowDate = o.now;
  const nowMs = nowDate ? () => nowDate().getTime() : undefined;
  const tokens = createTokenProvider({
    clientId: o.clientId,
    clientSecret: o.clientSecret,
    tokenUrl: o.tokenUrl,
    timeoutMs: o.timeoutMs,
    fetch: o.fetch,
    now: nowMs,
    tokenCache: o.tokenCache,
  });
  const http = createHttp({
    tokens,
    retailer: o.retailer,
    baseUrl: o.baseUrl,
    timeoutMs: o.timeoutMs,
    maxRetries: o.maxRetries,
    getRateLimitPerHour: o.getRateLimit?.perHour,
    fetch: o.fetch,
    sleep: o.sleep,
    now: nowMs,
  });
  const onWarning = o.onWarning;
  // A throwing user callback must never break a call (especially after a write has been sent).
  const safeWarn = onWarning
    ? (w: KiotVietWarning) => {
        try {
          onWarning(w);
        } catch {
          /* ignored */
        }
      }
    : undefined;
  const ctx: NormalizeContext = { retailer: o.retailer, warn: safeWarn };

  function toPage<T>(
    raw: { data: unknown[]; removedIds: number[]; total: number | null },
    normalize: (r: unknown, c: NormalizeContext) => T,
  ): Page<T> {
    const page: Page<T> = { items: [], failures: [], removedIds: raw.removedIds, total: raw.total };
    for (const r of raw.data) {
      try {
        page.items.push(normalize(r, ctx));
      } catch (e) {
        if (!(e instanceof KiotVietPayloadError)) throw e;
        page.failures.push({ id: rawId(r), reason: e.message });
      }
    }
    return page;
  }

  async function* paged<T>(
    path: string,
    normalize: (r: unknown, c: NormalizeContext) => T,
    base: Query,
    q: IterateQuery,
    supportsRemoved: boolean,
  ): AsyncGenerator<Page<T>, void, undefined> {
    const query: Query = { ...base };
    if (q.modifiedSince) query.lastModifiedFrom = q.modifiedSince;
    if (q.includeRemoved && supportsRemoved) query.includeRemoveIds = true;
    for await (const raw of iteratePages(http, path, query, { pageSize: q.pageSize, signal: q.signal })) {
      yield toPage(raw, normalize);
    }
  }

  async function detail<T>(path: string, normalize: (r: unknown, c: NormalizeContext) => T): Promise<T> {
    return normalize(unwrap(await http.get<unknown>(path), path), ctx);
  }

  async function detailOrNull<T>(path: string, normalize: (r: unknown, c: NormalizeContext) => T): Promise<T | null> {
    try {
      return await detail(path, normalize);
    } catch (e) {
      if (e instanceof KiotVietError && e.kind === 'not_found') return null;
      throw e;
    }
  }

  const code = (c: string) => encodeURIComponent(c);

  async function invoicesOf(orderId: number): Promise<KiotVietInvoice[]> {
    const out: KiotVietInvoice[] = [];
    for await (const p of paged('/invoices', normalizeInvoice, { orderId }, {}, false)) {
      const bad = p.failures[0];
      if (bad) {
        throw new KiotVietPayloadError(`invoice ${bad.id ?? '?'} of order ${orderId} could not be read: ${bad.reason}`, {
          endpoint: '/invoices',
        });
      }
      out.push(...p.items);
    }
    return out;
  }

  // The invoice-to-order link is unverified live (sample invoices have an empty orderCode) and GET /orders/{id}
  // carries no embedded invoice reference, so GET /invoices?orderId= is the only source used here.
  async function invoicing(orderId: number): Promise<OrderInvoicing & { unfiltered: KiotVietInvoice[] }> {
    assertOrderId(orderId);
    const order = await detail(`/orders/${orderId}`, normalizeOrder);
    const unfiltered = await invoicesOf(orderId);
    const r = summarizeInvoicing(order, unfiltered);
    for (const w of r.warnings) ctx.warn?.(w);
    return { ...r, unfiltered };
  }

  return {
    retailer: o.retailer,

    async getSettings() {
      const b = await http.get<unknown>('/settings');
      if (!isRecord(b)) throw new KiotVietPayloadError('GET /settings returned a non-object body', { endpoint: '/settings', raw: b });
      return {
        allowOrderWhenOutOfStock: bool(b.AllowOrderWhenOutStock),
        allowSellWhenOrderOutOfStock: bool(b.AllowSellWhenOrderOutStock),
        allowSellWhenOutOfStock: bool(b.AllowSellWhenOutStock),
        manageCustomerByBranch: bool(b.ManagerCustomerByBranch),
      };
    },

    async listTaxes() {
      const out: KiotVietTax[] = [];
      for await (const p of iteratePages(http, '/tax', {})) {
        for (const r of p.data) {
          if (!isRecord(r) || typeof r.id !== 'number') continue;
          out.push({
            taxId: r.id,
            name: typeof r.name === 'string' ? r.name : '',
            rate: typeof r.value === 'number' ? r.value : null,
            method: taxMethod(r.type, r.typeName),
          });
        }
      }
      return out;
    },

    iterateProducts: (q = {}) =>
      paged('/products', normalizeProduct, { includeInventory: true, orderBy: 'modifiedDate', orderDirection: 'Asc' }, q, true),
    iterateBranches: (q = {}) => paged('/branches', normalizeBranch, {}, q, true),
    iterateUsers: (q = {}) => paged('/users', normalizeUser, {}, q, true),
    iterateSaleChannels: (q = {}) => paged('/salechannel', normalizeSaleChannel, {}, q, false),
    iterateBankAccounts: (q = {}) => paged('/BankAccounts', normalizeBankAccount, {}, q, true),

    getProduct: (id) => detail(`/products/${id}`, normalizeProduct),
    getProductByCode: (c) => detailOrNull(`/products/code/${code(c)}`, normalizeProduct),
    getCustomer: (id) => detail(`/customers/${id}`, normalizeCustomer),
    async findCustomers(q) {
      let query: Query;
      let wantE164: string | null = null;
      let wantCode: string | null = null;
      if ('phone' in q) {
        wantE164 = toPhoneE164(q.phone);
        if (wantE164 === null) throw new KiotVietError('phone is not a valid Vietnamese number', { kind: 'validation' });
        query = { contactNumber: toKvPhone(wantE164) };
      } else {
        const c = typeof q.code === 'string' ? q.code.trim() : '';
        if (c === '') {
          throw new KiotVietError('customer code is required', { kind: 'validation' });
        }
        query = { code: c };
        wantCode = c;
      }
      const out: KiotVietCustomer[] = [];
      for await (const p of paged('/customers', normalizeCustomer, query, {}, false)) {
        const bad = p.failures[0];
        if (bad) {
          throw new KiotVietPayloadError(`customer ${bad.id ?? '?'} could not be read: ${bad.reason}`, { endpoint: '/customers' });
        }
        for (const cu of p.items) {
          if (wantCode !== null ? cu.code.trim() === wantCode : toPhoneE164(cu.phone) === wantE164) out.push(cu);
        }
      }
      return out;
    },

    async createCustomer(input) {
      validateCustomerInput(input, 'create');
      const branchId = input.branchId ?? o.defaults?.branchId;
      if (branchId === undefined) {
        throw new KiotVietError('createCustomer requires branchId (input or defaults.branchId)', { kind: 'validation' });
      }
      const body = buildCustomerBody({ ...input, branchId });
      const res = await http.post<unknown>('/customers', body);
      // The customer may exist from here on: report any failure as uncertain so the app looks it up before retrying.
      try {
        return normalizeCustomer(unwrap(res, '/customers'), ctx);
      } catch (e) {
        throw new KiotVietError(
          `POST /customers was sent but its response could not be processed (${e instanceof Error ? e.message : 'unknown error'}); the customer may exist, look it up with findCustomers (phone or code) before retrying`,
          { kind: 'uncertain', endpoint: '/customers', raw: pickRaw(res, ['id', 'code']) },
        );
      }
    },

    async updateCustomer(id, input) {
      if (!Number.isInteger(id) || id <= 0) throw new KiotVietError('customer id must be a positive integer', { kind: 'validation' });
      const hasField = Object.values(input).some((v) => v !== undefined);
      if (!hasField) throw new KiotVietError('updateCustomer needs at least one field', { kind: 'validation' });
      validateCustomerInput(input, 'update');
      const path = `/customers/${id}`;
      const current = await detail(path, normalizeCustomer);
      validateMergedOrganization(current, input);
      // The live-verified PUT shape always carries code, name and contactNumber. Whether PUT replaces omitted fields
      // is unverified, so the current e-invoice fields are re-sent under the caller's changes.
      const base: Record<string, unknown> = { code: current.code, name: current.name };
      if (current.phone) base.contactNumber = current.phone;
      const cr = isRecord(current.raw) ? current.raw : {};
      const curEi: Record<string, unknown> = {
        buyerType: current.buyerType,
        organization: current.organization,
        taxCode: current.taxCode,
        address: current.einvoice.address,
        buyerName: current.einvoice.buyerName,
        displayName: current.einvoice.displayName,
        email: current.einvoice.email,
        phone: current.einvoice.phone,
        idNumber: nonBlank(cr.passportNumber),
        budgetCode: nonBlank(cr.budgetCodeEInvoice),
        bankName: nonBlank(cr.bankNameEinv),
        bankAccount: nonBlank(cr.bankNumberEinv),
        administrativeAreaId: typeof cr.administrativeAreaIdEInvoice === 'number' ? cr.administrativeAreaIdEInvoice : undefined,
      };
      const merged: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(curEi)) if (v !== null && v !== undefined) merged[k] = v;
      for (const [k, v] of Object.entries(input.einvoice ?? {})) if (v !== undefined) merged[k] = v;
      const body = { ...base, ...buildCustomerBody({ ...input, einvoice: merged as UpdateCustomerInput['einvoice'] }) };
      const res = await http.put<unknown>(path, body);
      let after: KiotVietCustomer;
      try {
        after = await detail(path, normalizeCustomer);
      } catch {
        return normalizeCustomer(unwrap(res, path), ctx);
      }
      const want = {
        buyerType: merged.buyerType,
        organization: merged.organization,
        taxCode: merged.taxCode,
        address: merged.address,
        email: merged.email,
      };
      const got = {
        buyerType: after.buyerType,
        organization: after.organization,
        taxCode: after.taxCode,
        address: after.einvoice.address,
        email: after.einvoice.email,
      };
      const bad = (Object.keys(want) as (keyof typeof want)[]).filter((k) => want[k] !== undefined && want[k] !== got[k]);
      if (bad.length > 0) {
        safeWarn?.({ code: 'einvoice_field_mismatch', detail: `customer ${id}: fields differ after update: ${bad.join(', ')}` });
      }
      return after;
    },

    getOrder: (id) => detail(`/orders/${id}`, normalizeOrder),
    getOrderByCode: (c) => detailOrNull(`/orders/code/${code(c)}`, normalizeOrder),
    getInvoice: (id) => detail(`/invoices/${id}`, normalizeInvoice),
    getInvoiceByCode: (c) => detailOrNull(`/invoices/code/${code(c)}`, normalizeInvoice),

    listOrders: (q) => {
      const base: Query = { lastModifiedFrom: q.modifiedSince };
      if (q.toDate) base.toDate = q.toDate;
      if (q.status && q.status.length > 0) base.status = q.status;
      return paged('/orders', normalizeOrder, base, { signal: q.signal }, false);
    },

    listInvoicesByOrder: (orderId) => invoicesOf(orderId),

    async createOrder(input) {
      validateOrderInput(input, o.defaults);
      const body = buildOrderBody(input, o.defaults ?? {});
      const res = await http.post<unknown>('/orders', body);
      // The order may already exist from here on: any failure is reported as uncertain so the app looks it up by
      // reference instead of resending.
      try {
        const warnings: KiotVietWarning[] = [];
        const wctx: NormalizeContext = {
          retailer: o.retailer,
          warn: (w) => {
            warnings.push(w);
            safeWarn?.(w);
          },
        };
        const order = normalizeOrder(unwrap(res, '/orders'), wctx);
        const add = (w: KiotVietWarning) => wctx.warn?.(w);
        if (input.expectedTotal !== undefined && input.expectedTotal !== order.total) {
          add({ code: 'total_mismatch', detail: `expected ${input.expectedTotal}, KiotViet total ${order.total}` });
        }
        if (input.prepayment && input.prepayment.amount !== order.totalPayment) {
          add({ code: 'payment_mismatch', detail: `prepayment ${input.prepayment.amount}, KiotViet totalPayment ${order.totalPayment}` });
        }
        return { id: order.id, code: order.code, reference: input.reference, status: order.status, total: order.total, warnings, raw: res };
      } catch (e) {
        throw new KiotVietError(
          `POST /orders was sent but its response could not be processed (${e instanceof Error ? e.message : 'unknown error'}); the order may exist, look it up with findOrderByReference before retrying`,
          { kind: 'uncertain', endpoint: '/orders', raw: pickRaw(res, ['id', 'code', 'status', 'total']) },
        );
      }
    },

    async createInvoice(input) {
      validateInvoiceInput(input, o.defaults);
      const body = buildInvoiceBody(input, o.defaults ?? {});
      const res = await http.post<unknown>('/invoices', body);
      try {
        const warnings: KiotVietWarning[] = [];
        const wctx: NormalizeContext = {
          retailer: o.retailer,
          warn: (w) => {
            warnings.push(w);
            safeWarn?.(w);
          },
        };
        const inv = normalizeInvoice(unwrap(res, '/invoices'), wctx);
        const add = (w: KiotVietWarning) => wctx.warn?.(w);
        if (input.expectedTotal !== undefined && input.expectedTotal !== inv.total) {
          add({ code: 'total_mismatch', detail: `expected ${input.expectedTotal}, KiotViet total ${inv.total}` });
        }
        const paid = input.payment?.amount ?? 0;
        if (paid !== inv.totalPayment) {
          add({ code: 'payment_mismatch', detail: `payment ${paid}, KiotViet totalPayment ${inv.totalPayment}` });
        }
        return { id: inv.id, code: inv.code, reference: input.reference, total: inv.total, totalPayment: inv.totalPayment, warnings, raw: res };
      } catch (e) {
        throw new KiotVietError(
          `POST /invoices was sent but its response could not be processed (${e instanceof Error ? e.message : 'unknown error'}); the invoice may exist, look it up with findInvoiceByReference before retrying`,
          { kind: 'uncertain', endpoint: '/invoices', raw: pickRaw(res, ['id', 'code', 'status', 'total']) },
        );
      }
    },

    async findInvoiceByReference(reference, q) {
      validateReference(reference);
      if (!(q?.since instanceof Date) || Number.isNaN(q.since.getTime())) {
        throw new KiotVietError('since must be a valid Date', { kind: 'validation' });
      }
      if (!Number.isInteger(q.customerId) || q.customerId <= 0) {
        throw new KiotVietError('customerId must be a positive integer', { kind: 'validation' });
      }
      const out: KiotVietInvoice[] = [];
      for await (const p of paged('/invoices', normalizeInvoice, { customerIds: [q.customerId], fromPurchaseDate: q.since }, {}, false)) {
        const bad = p.failures[0];
        if (bad) {
          throw new KiotVietPayloadError(`invoice ${bad.id ?? '?'} could not be read: ${bad.reason}`, { endpoint: '/invoices' });
        }
        for (const x of p.items) {
          if (x.status.stage === 'cancelled') continue;
          // The list endpoint (2.12.1) documents no `description`: a row without the key is read in detail, otherwise a
          // reference lookup after an `uncertain` create would always come back empty and the caller would create a duplicate.
          const listed = isRecord(x.raw) && 'description' in x.raw;
          const inv = listed ? x : await detail(`/invoices/${x.id}`, normalizeInvoice);
          if (inv.reference === reference && inv.status.stage !== 'cancelled') out.push(inv);
        }
      }
      return out;
    },

    async findOrderByReference(reference, q) {
      validateReference(reference);
      if (!(q?.since instanceof Date) || Number.isNaN(q.since.getTime())) {
        throw new KiotVietError('since must be a valid Date', { kind: 'validation' });
      }
      const out: KiotVietOrder[] = [];
      for await (const p of paged('/orders', normalizeOrder, { lastModifiedFrom: q.since }, {}, false)) {
        const bad = p.failures[0];
        if (bad) {
          throw new KiotVietPayloadError(`order ${bad.id ?? '?'} could not be read: ${bad.reason}`, { endpoint: '/orders' });
        }
        out.push(...p.items.filter((x) => x.reference === reference));
      }
      return out;
    },

    async getOrderInvoicing(orderId) {
      const { unfiltered: _u, ...r } = await invoicing(orderId);
      return r;
    },

    /**
     * Not atomic: an invoice created in the KiotViet UI between the check and the DELETE is an inherent race.
     * A not_found order is a wrong id (a deleted order still reads as status 4), so it propagates.
     */
    async cancelOrder(id, opts = {}) {
      const state = await invoicing(id);
      // Decide on the unfiltered list: the ownership filter must never let a real active invoice through to DELETE.
      const blocking = state.unfiltered.find((i) => i.status.stage !== 'cancelled');
      if (blocking) {
        throw new KiotVietError(`order ${id} has an active invoice; cancel the invoice in KiotViet first`, {
          kind: 'conflict',
          endpoint: `/orders/${id}`,
          existing: blocking,
        });
      }
      const stage = state.order.status.stage;
      if (stage === 'cancelled') return { alreadyCancelled: true };
      // The invoice link is unverified live, so an empty invoice list is not proof: only draft/confirmed orders are deleted.
      if (stage !== 'draft' && stage !== 'confirmed') {
        throw new KiotVietError(`order ${id} is in stage ${stage}; only draft or confirmed orders can be cancelled here`, {
          kind: 'conflict',
          endpoint: `/orders/${id}`,
          existing: state.order,
        });
      }
      await http.delete(`/orders/${id}`, { IsVoidPayment: opts.voidPayments === true });
      return { alreadyCancelled: false };
    },
  };
}

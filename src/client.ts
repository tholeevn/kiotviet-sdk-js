import { createTokenProvider, type TokenCache } from './auth.js';
import { KiotVietError, KiotVietPayloadError } from './errors.js';
import { createHttp, type Http, type Query } from './http.js';
import { normalizeBankAccount, normalizeBranch, normalizeProduct, normalizeSaleChannel, normalizeUser } from './normalize/catalog.js';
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
  // Customer and order write methods are added to this interface by later tasks.
}

/** Shared by client.ts and later tasks: the pieces a method implementation needs. */
export type ClientInternals = { http: Http; ctx: NormalizeContext; options: KiotVietClientOptions };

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
  const ctx: NormalizeContext = { retailer: o.retailer, warn: o.onWarning };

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

    async listInvoicesByOrder(orderId) {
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
    },
  };
}

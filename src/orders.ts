import { KiotVietError } from './errors.js';
import { formatDescription, toKvPhone, toPhoneE164 } from './normalize/common.js';
import { formatKvTime } from './time.js';
import type { KiotVietInvoice, KiotVietOrder, KiotVietWarning } from './types.js';

export type CreateOrderInput = {
  reference: string;
  branchId?: number;
  soldById?: number;
  saleChannelId?: number;
  purchaseDate?: Date;
  customer: { id: number } | { code: string };
  items: Array<{
    product: { id: number } | { code: string };
    quantity: number;
    /** VND, at most 2 decimals; KiotViet rounds the line amount itself. */
    unitPrice: number;
    /** VND amount, deducted PER UNIT (measured on a live retailer 2026-12-24: 4 × (280091 − 2), not 4 × 280091 − 2). */
    discount?: number;
    note?: string;
    taxId?: number;
  }>;
  orderDiscount?: number;
  note?: string;
  // No codAmount: KiotViet has no COD amount field; it sets `usingCod` itself when orderDelivery is sent.
  delivery?: {
    receiver: string;
    phone: string;
    address: string;
    locationName?: string;
    wardName?: string;
    fee?: number;
    trackingCode?: string;
    partnerCode?: string;
    weightGrams?: number;
  };
  prepayment?: { amount: number; method: 'cash' | 'card' | 'transfer'; bankAccountId?: number };
  expectedTotal?: number;
};

export type OrderDefaults = { branchId?: number; soldById?: number; saleChannelId?: number };

export type CreatedOrder = {
  id: number;
  code: string;
  reference: string;
  status: KiotVietOrder['status'];
  total: number;
  warnings: KiotVietWarning[];
  raw: unknown;
};

export type OrderInvoicing = {
  order: KiotVietOrder;
  invoices: KiotVietInvoice[];
  activeInvoice: KiotVietInvoice | null;
  invoiced: boolean;
  warnings: KiotVietWarning[];
};

// Findings: a 300-character description is stored intact; longer is untested, so cap client-side.
const MAX_DESCRIPTION = 300;

function bad(msg: string): never {
  throw new KiotVietError(msg, { kind: 'validation' });
}

export function validateReference(reference: unknown): asserts reference is string {
  if (typeof reference !== 'string' || reference === '' || reference !== reference.trim()) {
    bad('reference must be a non-empty string without leading or trailing whitespace');
  }
  if (reference.length > 50) bad('reference must be at most 50 characters');
  if (reference.includes(']')) bad('reference must not contain "]"');
}

function money(v: unknown, what: string): void {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) bad(`${what} must be a non-negative integer (dong)`);
}

/** Unit price: VND with at most 2 decimals (KiotViet `price` is decimal; KiotViet rounds the line amount itself). */
function price(v: unknown, what: string): void {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || Math.abs(Math.round(v * 100) - v * 100) > 1e-6) {
    bad(`${what} must be a non-negative amount with at most 2 decimals (dong)`);
  }
}

function posId(v: unknown, what: string): void {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) bad(`${what} must be a positive integer`);
}

function ref(v: unknown, what: string): void {
  const r = v as { id?: unknown; code?: unknown } | null | undefined;
  if (r && typeof r === 'object' && r.id !== undefined) return posId(r.id, `${what}.id`);
  if (r && typeof r === 'object' && typeof r.code === 'string' && r.code.trim() !== '') return;
  bad(`${what} needs an id or a code`);
}

export function validateOrderInput(input: CreateOrderInput, defaults: OrderDefaults = {}): void {
  validateReference(input.reference);
  if ((input.branchId ?? defaults.branchId) === undefined) {
    bad('createOrder requires branchId (input or defaults.branchId)');
  }
  for (const [k, v] of [
    ['branchId', input.branchId ?? defaults.branchId],
    ['soldById', input.soldById ?? defaults.soldById],
    ['saleChannelId', input.saleChannelId ?? defaults.saleChannelId],
  ] as const) {
    if (v !== undefined) posId(v, k);
  }
  ref(input.customer, 'customer');
  if (!Array.isArray(input.items) || input.items.length === 0) bad('items must not be empty');
  input.items.forEach((it, i) => {
    ref(it.product, `items[${i}].product`);
    if (typeof it.quantity !== 'number' || !Number.isFinite(it.quantity) || it.quantity <= 0) {
      bad(`items[${i}].quantity must be a number greater than 0`);
    }
    price(it.unitPrice, `items[${i}].unitPrice`);
    if (it.discount !== undefined) money(it.discount, `items[${i}].discount`);
    if (it.taxId !== undefined) posId(it.taxId, `items[${i}].taxId`);
  });
  if (input.orderDiscount !== undefined) money(input.orderDiscount, 'orderDiscount');
  if (input.expectedTotal !== undefined && !Number.isFinite(input.expectedTotal)) bad('expectedTotal must be a number');
  if (input.purchaseDate !== undefined && (!(input.purchaseDate instanceof Date) || Number.isNaN(input.purchaseDate.getTime()))) bad('purchaseDate is invalid');
  if (formatDescription(input.reference, input.note).length > MAX_DESCRIPTION) {
    bad(`reference and note together must be at most ${MAX_DESCRIPTION} characters`);
  }
  const d = input.delivery;
  if (d) {
    for (const k of ['receiver', 'phone', 'address'] as const) {
      if (typeof d[k] !== 'string' || d[k].trim() === '') bad(`delivery.${k} is required`);
    }
    if (toPhoneE164(d.phone) === null) bad('delivery.phone is not a valid Vietnamese number');
    if (d.fee !== undefined) money(d.fee, 'delivery.fee');
    if (d.weightGrams !== undefined && (!Number.isFinite(d.weightGrams) || d.weightGrams < 0)) {
      bad('delivery.weightGrams must be a non-negative number');
    }
  }
  const p = input.prepayment;
  if (p) {
    money(p.amount, 'prepayment.amount');
    if (typeof p.method !== 'string' || !Object.hasOwn(METHODS, p.method)) bad('prepayment.method must be cash, card or transfer');
    if (p.bankAccountId !== undefined) posId(p.bankAccountId, 'prepayment.bankAccountId');
  }
}

const METHODS = { cash: 'Cash', card: 'Card', transfer: 'Transfer' } as const;

function clean(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/**
 * Request body for POST /orders. Key names follow the live-accepted bodies in test/fixtures/order-create-*.json.
 * `purchaseDate` is sent only when the caller sets it: KiotViet rejects any sale-time field unless the retailer has turned on the
 * "Không cho phép thay đổi thời gian bán hàng" setting (docs/kiotviet-api/orders.md); without it the server uses the current time.
 */
export function buildOrderBody(input: CreateOrderInput, defaults: OrderDefaults): Record<string, unknown> {
  const customer = 'id' in input.customer && input.customer.id !== undefined ? { id: input.customer.id } : { code: (input.customer as { code: string }).code };
  const orderDetails = input.items.map((it) => {
    const p = it.product;
    return clean({
      productId: 'id' in p ? p.id : undefined,
      productCode: 'code' in p ? p.code : undefined,
      quantity: it.quantity,
      price: it.unitPrice,
      discount: it.discount,
      note: it.note,
      // Unverified live: the tax fixture was skipped. Name per the KiotViet docs/findings (request uses OrderDetailTaxs).
      OrderDetailTaxs: it.taxId !== undefined ? [{ taxId: it.taxId }] : undefined,
    });
  });
  const d = input.delivery;
  const orderDelivery = d
    ? clean({
        // receiver/contactNumber/address/price verified live (order-create-delivery.json); the rest follow the docs.
        receiver: d.receiver,
        contactNumber: toKvPhone(toPhoneE164(d.phone) ?? d.phone),
        address: d.address,
        locationName: d.locationName,
        wardName: d.wardName,
        price: d.fee,
        deliveryCode: d.trackingCode,
        partnerDelivery: d.partnerCode !== undefined ? { code: d.partnerCode } : undefined,
        weight: d.weightGrams,
      })
    : undefined;
  const p = input.prepayment;
  return clean({
    makeInvoice: false,
    branchId: input.branchId ?? defaults.branchId,
    soldById: input.soldById ?? defaults.soldById,
    saleChannelId: input.saleChannelId ?? defaults.saleChannelId,
    purchaseDate: input.purchaseDate !== undefined ? formatKvTime(input.purchaseDate) : undefined,
    description: formatDescription(input.reference, input.note),
    discount: input.orderDiscount,
    customer,
    orderDetails,
    orderDelivery,
    method: p ? METHODS[p.method] : undefined,
    totalPayment: p ? p.amount : 0,
    accountId: p?.bankAccountId,
  });
}

export function assertOrderId(id: number): void {
  posId(id, 'order id');
}

/** An invoice counts as active unless it is known to be cancelled (unknown stages are treated as active). */
export function summarizeInvoicing(order: KiotVietOrder, all: KiotVietInvoice[]): OrderInvoicing {
  const warnings: KiotVietWarning[] = [];
  // The invoice-to-order link is unverified live: drop invoices that clearly belong to another order.
  const invoices = all.filter((i) => {
    const rawCode = (i.raw as { orderCode?: unknown } | null)?.orderCode;
    const codeBad = typeof rawCode === 'string' && rawCode !== '' && rawCode !== order.code;
    const idBad = i.orderId !== null && i.orderId !== order.id;
    if (codeBad || idBad) {
      warnings.push({ code: 'invoice_order_mismatch', detail: `invoice ${i.id} does not belong to order ${order.id}` });
    }
    return !(codeBad || idBad);
  });
  const active = invoices.filter((i) => i.status.stage !== 'cancelled').sort((a, b) => a.id - b.id);
  if (active.length > 1) {
    warnings.push({ code: 'multiple_active_invoices', detail: `order ${order.id}: ${active.map((i) => i.id).join(', ')}` });
  }
  if (order.status.stage === 'completed' && invoices.length === 0) {
    warnings.push({ code: 'completed_without_invoice', detail: `order ${order.id} is completed but no invoice was found (the invoice link is unverified)` });
  }
  return { order, invoices, activeInvoice: active[0] ?? null, invoiced: active.length > 0, warnings };
}

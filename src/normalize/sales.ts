import { KiotVietPayloadError } from '../errors.js';
import { parseKvTime } from '../time.js';
import type {
  InvoiceStage,
  KiotVietCustomer,
  KiotVietInvoice,
  KiotVietOrder,
  KiotVietOrderItem,
  NormalizeContext,
  OrderStage,
} from '../types.js';
import { modifiedAt, obj, parseReference, requireId, str, toDong, toNumber, toPhoneE164 } from './common.js';

function record(raw: unknown, what: string): Record<string, unknown> {
  const o = obj(raw);
  if (!o) throw new KiotVietPayloadError(`${what}: not an object`, { raw });
  return o;
}

// Verified live (docs/dev-findings.md): 1 = "Phiếu tạm", 4 = "Đã hủy".
// 2, 3, 5 come from the KiotViet docs and are unverified.
const ORDER_STAGES: Record<number, OrderStage> = { 1: 'draft', 2: 'delivering', 3: 'completed', 4: 'cancelled', 5: 'confirmed' };
// Verified live: 1 = "Hoàn thành". 2, 3, 5 are from the docs, unverified.
const INVOICE_STAGES: Record<number, InvoiceStage> = { 1: 'completed', 2: 'cancelled', 3: 'processing', 5: 'undeliverable' };

export function orderStage(code: number | null): OrderStage {
  return (code !== null && ORDER_STAGES[code]) || 'unknown';
}

export function invoiceStage(code: number | null): InvoiceStage {
  return (code !== null && INVOICE_STAGES[code]) || 'unknown';
}

function status<S extends string>(
  r: Record<string, unknown>,
  stageOf: (c: number | null) => S,
  kind: string,
  ctx: NormalizeContext,
): { code: number | null; name: string | null; stage: S } {
  const code = toNumber(r.status);
  const stage = stageOf(code);
  if (stage === 'unknown') {
    ctx.warn?.({ code: 'unknown_status', detail: `${kind} ${String(r.id)}: status ${String(r.status)} (${String(r.statusValue)})` });
  }
  return { code, name: str(r.statusValue), stage };
}

export function normalizeCustomer(raw: unknown, ctx: NormalizeContext): KiotVietCustomer {
  const r = record(raw, 'customer');
  const id = requireId(r, 'customer');
  const type = toNumber(r.type);
  const phone = str(r.contactNumber);
  return {
    retailer: ctx.retailer,
    id,
    code: str(r.code) ?? '',
    name: str(r.name) ?? '',
    phone,
    phoneE164: toPhoneE164(phone),
    email: str(r.email),
    address: str(r.address),
    buyerType: type === 0 ? 'individual' : type === 1 ? 'organization' : null,
    organization: str(r.organization),
    taxCode: str(r.taxCode),
    einvoice: {
      buyerName: str(r.buyerNameEInvoice),
      displayName: str(r.nameEInvoice),
      address: str(r.addressEInvoice),
      email: str(r.emailEInvoice),
      phone: str(r.contactNumberEInvoice),
      idNumber: str(r.IdentificationNumber),
    },
    modifiedAt: modifiedAt(r),
    raw,
  };
}

function normalizeItem(raw: unknown, ctx: NormalizeContext): KiotVietOrderItem | null {
  const r = obj(raw);
  const productId = r ? toNumber(r.productId) : null;
  if (!r || productId === null) return null;
  return {
    productId,
    productCode: str(r.productCode),
    productName: str(r.productName),
    quantity: toNumber(r.quantity) ?? 0,
    unitPrice: toDong(r.price, ctx, 'orderDetails.price'),
    discount: toDong(r.discount, ctx, 'orderDetails.discount'),
    note: str(r.note),
  };
}

export function normalizeOrder(raw: unknown, ctx: NormalizeContext): KiotVietOrder {
  const r = record(raw, 'order');
  const id = requireId(r, 'order');
  const details = Array.isArray(r.orderDetails) ? r.orderDetails : r.orderDetails != null ? [r.orderDetails] : [];
  const { reference, note } = parseReference(r.description);
  return {
    retailer: ctx.retailer,
    id,
    code: str(r.code) ?? '',
    reference,
    note,
    status: status(r, orderStage, 'order', ctx),
    branchId: toNumber(r.branchId),
    customerId: toNumber(r.customerId),
    // Raw total as the API computes it (can be negative); never recomputed.
    total: toDong(r.total, ctx, 'total'),
    totalPayment: toDong(r.totalPayment, ctx, 'totalPayment'),
    discount: toDong(r.discount, ctx, 'discount'),
    purchaseDate: parseKvTime(r.purchaseDate),
    createdAt: parseKvTime(r.createdDate),
    modifiedAt: modifiedAt(r),
    items: details.flatMap((d) => {
      const i = normalizeItem(d, ctx);
      return i ? [i] : [];
    }),
    raw,
  };
}

export function normalizeInvoice(raw: unknown, ctx: NormalizeContext): KiotVietInvoice {
  const r = record(raw, 'invoice');
  const id = requireId(r, 'invoice');
  return {
    retailer: ctx.retailer,
    id,
    code: str(r.code) ?? '',
    orderId: toNumber(r.orderId),
    reference: parseReference(r.description).reference,
    status: status(r, invoiceStage, 'invoice', ctx),
    total: toDong(r.total, ctx, 'total'),
    totalPayment: toDong(r.totalPayment, ctx, 'totalPayment'),
    purchaseDate: parseKvTime(r.purchaseDate),
    raw,
  };
}

import { KiotVietError } from './errors.js';
import { formatDescription } from './normalize/common.js';
import { validateOrderInput, type CreateOrderInput, type OrderDefaults } from './orders.js';
import type { KiotVietWarning } from './types.js';

/**
 * Plain-sale invoice (POST /invoices, docs 2.12.3): no delivery, no COD, paid in full by bank transfer. Same line fields as an
 * order (unit price with at most 2 decimals, no line discount needed). `purchaseDate` is never sent (see buildOrderBody).
 */
export type CreateInvoiceInput = Omit<CreateOrderInput, 'delivery' | 'prepayment' | 'purchaseDate' | 'customer'> & {
  customer: { id: number };
  payment: { method: 'transfer'; accountId: number; amount: number };
};

export type CreatedInvoice = {
  id: number;
  code: string;
  reference: string;
  total: number;
  totalPayment: number;
  warnings: KiotVietWarning[];
  raw: unknown;
};

function bad(msg: string): never {
  throw new KiotVietError(msg, { kind: 'validation' });
}

const posInt = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v > 0;

export function validateInvoiceInput(input: CreateInvoiceInput, defaults: OrderDefaults = {}): void {
  const c = input.customer as { id?: unknown } | undefined;
  if (!c || typeof c !== 'object' || !posInt(c.id)) bad('createInvoice requires customer.id (a positive integer)');
  const { payment, ...rest } = input;
  validateOrderInput(rest as CreateOrderInput, defaults);
  const p = payment as { method?: unknown; accountId?: unknown; amount?: unknown } | undefined;
  if (!p || p.method !== 'transfer') bad('payment.method must be transfer');
  if (!posInt(p.accountId)) bad('payment.accountId must be a positive integer');
  const a = p.amount;
  if (typeof a !== 'number' || !Number.isFinite(a) || a < 0 || Math.abs(Math.round(a * 100) - a * 100) > 1e-6) {
    bad('payment.amount must be a non-negative amount with at most 2 decimals (dong)');
  }
}

function clean(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/**
 * Request body for POST /invoices. Field names per the KiotViet docs (2.12.3); not yet verified on a live retailer
 * (docs/dev-findings.md). `description` is not listed in the request docs but is returned by reads; the app relies on it to find
 * an invoice again after an uncertain POST.
 */
export function buildInvoiceBody(input: CreateInvoiceInput, defaults: OrderDefaults): Record<string, unknown> {
  const invoiceDetails = input.items.map((it) => {
    const p = it.product;
    return clean({
      productId: 'id' in p ? p.id : undefined,
      productCode: 'code' in p ? p.code : undefined,
      quantity: it.quantity,
      price: it.unitPrice,
      discount: it.discount,
      note: it.note,
      InvoiceDetailTaxs: it.taxId !== undefined ? [{ taxId: it.taxId }] : undefined,
    });
  });
  return clean({
    branchId: input.branchId ?? defaults.branchId,
    soldById: input.soldById ?? defaults.soldById,
    saleChannelId: input.saleChannelId ?? defaults.saleChannelId,
    customerId: input.customer.id,
    description: formatDescription(input.reference, input.note),
    discount: input.orderDiscount,
    invoiceDetails,
    totalPayment: input.payment.amount,
    method: 'Transfer',
    accountId: input.payment.accountId,
    usingCod: false,
  });
}

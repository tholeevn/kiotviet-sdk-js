import { KiotVietPayloadError } from '../errors.js';
import { parseKvTime } from '../time.js';
import type {
  KiotVietBankAccount,
  KiotVietBranch,
  KiotVietProduct,
  KiotVietSaleChannel,
  KiotVietUser,
  NormalizeContext,
} from '../types.js';
import { bool, modifiedAt, obj, requireId, str, toDong, toNumber } from './common.js';

function record(raw: unknown, what: string): Record<string, unknown> {
  const o = obj(raw);
  if (!o) throw new KiotVietPayloadError(`${what}: not an object`, { raw });
  return o;
}

// Detail `type` byte (docs, productType param): 1 combo, 2 normal, 3 service. Only 2 seen live.
function productType(v: unknown): KiotVietProduct['productType'] {
  const n = toNumber(v);
  return n === 1 ? 'combo' : n === 2 ? 'normal' : n === 3 ? 'service' : null;
}

export function normalizeProduct(raw: unknown, ctx: NormalizeContext): KiotVietProduct {
  const r = record(raw, 'product');
  const id = requireId(r, 'product');
  const code = str(r.code);
  if (code === null) throw new KiotVietPayloadError('product: missing code', { raw });
  const attributes = (Array.isArray(r.attributes) ? r.attributes : []).flatMap((a) => {
    const o = obj(a);
    const name = o ? str(o.attributeName) : null;
    return o && name !== null ? [{ name, value: str(o.attributeValue) ?? '' }] : [];
  });
  const inventories = (Array.isArray(r.inventories) ? r.inventories : []).flatMap((i) => {
    const o = obj(i);
    const branchId = o ? toNumber(o.branchId) : null;
    if (!o || branchId === null) return [];
    const cost = toNumber(o.cost);
    return [
      {
        branchId,
        onHand: toNumber(o.onHand) ?? 0,
        reserved: toNumber(o.reserved) ?? 0,
        cost: cost === null ? null : toDong(cost, ctx, 'inventory.cost'),
      },
    ];
  });
  return {
    retailer: ctx.retailer,
    id,
    code,
    barcode: str(r.barCode),
    name: str(r.name) ?? code,
    fullName: str(r.fullName) ?? str(r.name) ?? code,
    categoryId: toNumber(r.categoryId),
    categoryName: str(r.categoryName),
    unit: str(r.unit),
    masterProductId: toNumber(r.masterProductId),
    masterUnitId: toNumber(r.masterUnitId),
    conversionValue: toNumber(r.conversionValue) ?? 1,
    attributes,
    hasVariants: r.hasVariants === true,
    allowsSale: r.allowsSale !== false,
    isActive: bool(r.isActive),
    productType: productType(r.type),
    basePrice: toDong(r.basePrice, ctx, 'basePrice'),
    taxRate: toNumber(r.taxRate),
    weight: toNumber(r.weight),
    inventories,
    createdAt: parseKvTime(r.createdDate),
    modifiedAt: modifiedAt(r),
    isRemoved: false,
    raw,
  };
}

export function normalizeBranch(raw: unknown, ctx: NormalizeContext): KiotVietBranch {
  const r = record(raw, 'branch');
  return {
    retailer: ctx.retailer,
    id: requireId(r, 'branch'),
    code: str(r.branchCode),
    name: str(r.branchName) ?? str(r.name) ?? '',
    address: str(r.address),
    phone: str(r.contactNumber),
    isRemoved: false,
    modifiedAt: modifiedAt(r),
    raw,
  };
}

export function normalizeUser(raw: unknown, ctx: NormalizeContext): KiotVietUser {
  const r = record(raw, 'user');
  return {
    retailer: ctx.retailer,
    id: requireId(r, 'user'),
    userName: str(r.userName),
    name: str(r.givenName) ?? str(r.name),
    phone: str(r.mobilePhone) ?? str(r.contactNumber),
    isRemoved: false,
    raw,
  };
}

export function normalizeSaleChannel(raw: unknown, ctx: NormalizeContext): KiotVietSaleChannel {
  const r = record(raw, 'saleChannel');
  return { retailer: ctx.retailer, id: requireId(r, 'saleChannel'), name: str(r.name) ?? '', isActive: bool(r.isActive), raw };
}

export function normalizeBankAccount(raw: unknown, ctx: NormalizeContext): KiotVietBankAccount {
  const r = record(raw, 'bankAccount');
  return {
    retailer: ctx.retailer,
    id: requireId(r, 'bankAccount'),
    bankName: str(r.bankName),
    accountNumber: str(r.accountNumber),
    description: str(r.description),
    isRemoved: false,
    modifiedAt: modifiedAt(r),
    raw,
  };
}

import { KiotVietError } from './errors.js';
import { toKvPhone, toPhoneE164 } from './normalize/common.js';

export type CustomerInput = {
  code?: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  locationName?: string;
  wardName?: string;
  gender?: 'male' | 'female';
  birthDate?: string; // 'YYYY-MM-DD'
  note?: string;
  groupIds?: number[];
  branchId?: number;
  einvoice?: {
    buyerType: 'individual' | 'organization';
    organization?: string;
    taxCode?: string;
    address?: string;
    buyerName?: string;
    /** Tên hiển thị trên HĐĐT (`nameEInvoice`). */
    displayName?: string;
    email?: string;
    phone?: string;
    idNumber?: string;
    budgetCode?: string;
    bankName?: string;
    bankAccount?: string;
    administrativeAreaId?: number;
  };
};

export type UpdateCustomerInput = Partial<Omit<CustomerInput, 'einvoice'>> & {
  einvoice?: Partial<NonNullable<CustomerInput['einvoice']>>;
};

function invalid(message: string): never {
  throw new KiotVietError(message, { kind: 'validation' });
}

const blank = (v: string | undefined) => v === undefined || v.trim() === '';

export function validateCustomerInput(input: UpdateCustomerInput, mode: 'create' | 'update'): void {
  if (mode === 'create' && blank(input.name)) invalid('customer name is required');
  if (mode === 'update' && input.name !== undefined && blank(input.name)) invalid('customer name must not be empty');
  if (input.phone !== undefined && toPhoneE164(input.phone) === null) invalid('customer phone is not a valid Vietnamese number');
  const e = input.einvoice;
  if (!e) return;
  if (e.buyerType === undefined ? mode === 'create' : e.buyerType !== 'individual' && e.buyerType !== 'organization') {
    invalid('einvoice.buyerType must be individual or organization');
  }
  if (e.taxCode !== undefined && e.taxCode.length > 50) invalid('einvoice.taxCode must be at most 50 characters');
  if (e.phone !== undefined && toPhoneE164(e.phone) === null) invalid('einvoice.phone is not a valid Vietnamese number');
  if (mode === 'create' && e.buyerType === 'organization') {
    if (blank(e.organization)) invalid('einvoice.organization is required for an organization buyer');
    if (blank(e.taxCode)) invalid('einvoice.taxCode is required for an organization buyer');
    if (blank(e.address)) invalid('einvoice.address is required for an organization buyer');
  }
}

function put(body: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined) body[key] = value;
}

/**
 * Maps CustomerInput to the KiotViet body. Never emits undefined values.
 * Live-verified: code, name, contactNumber, branchId (plain number), type,
 * organization, taxCode, addressEInvoice, emailEInvoice. The remaining e-invoice
 * field names (passportNumber, buyerNameEInvoice, bankNumberEinv, ...) follow the
 * API docs and are unverified. nameEInvoice (displayName) is sent only when given: a customer created with buyerNameEInvoice
 * alone shows an empty name in KiotViet's e-invoice section (seen on a live retailer 2026-12-24).
 */
export function buildCustomerBody(input: UpdateCustomerInput): Record<string, unknown> {
  const b: Record<string, unknown> = {};
  put(b, 'code', input.code);
  put(b, 'name', input.name);
  if (input.phone !== undefined) {
    const e164 = toPhoneE164(input.phone);
    b.contactNumber = e164 ? toKvPhone(e164) : input.phone;
  }
  put(b, 'email', input.email);
  put(b, 'address', input.address);
  put(b, 'locationName', input.locationName);
  put(b, 'wardName', input.wardName);
  if (input.gender !== undefined) b.gender = input.gender === 'male';
  put(b, 'birthDate', input.birthDate);
  put(b, 'comments', input.note);
  put(b, 'groupIds', input.groupIds);
  put(b, 'branchId', input.branchId);
  const e = input.einvoice;
  if (e) {
    if (e.buyerType !== undefined) b.type = e.buyerType === 'organization' ? 1 : 0;
    put(b, 'organization', e.organization);
    put(b, 'taxCode', e.taxCode);
    put(b, 'addressEInvoice', e.address);
    put(b, 'buyerNameEInvoice', e.buyerName);
    put(b, 'nameEInvoice', e.displayName);
    put(b, 'emailEInvoice', e.email);
    if (e.phone !== undefined) {
      const e164 = toPhoneE164(e.phone);
      b.contactNumberEInvoice = e164 ? toKvPhone(e164) : e.phone;
    }
    put(b, 'passportNumber', e.idNumber);
    put(b, 'budgetCodeEInvoice', e.budgetCode);
    put(b, 'bankNameEinv', e.bankName);
    put(b, 'bankNumberEinv', e.bankAccount);
    put(b, 'administrativeAreaIdEInvoice', e.administrativeAreaId);
  }
  return b;
}

/** Update-mode check: organization fields must be present on the merged (current + input) record. */
export function validateMergedOrganization(
  current: { buyerType: 'individual' | 'organization' | null; organization: string | null; taxCode: string | null; einvoice: { address: string | null } },
  input: UpdateCustomerInput,
): void {
  const e = input.einvoice;
  const type = e?.buyerType ?? current.buyerType;
  if (type !== 'organization') return;
  if (blank(e?.organization ?? current.organization ?? undefined)) invalid('organization is required for an organization buyer');
  if (blank(e?.taxCode ?? current.taxCode ?? undefined)) invalid('taxCode is required for an organization buyer');
  if (blank(e?.address ?? current.einvoice.address ?? undefined)) invalid('einvoice address is required for an organization buyer');
}

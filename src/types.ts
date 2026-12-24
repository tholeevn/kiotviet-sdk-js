export type KiotVietWarning = {
  code: 'non_integer_money' | 'total_mismatch' | 'multiple_active_invoices' | 'unknown_status' | 'invoice_order_mismatch' | 'payment_mismatch' | 'completed_without_invoice' | 'einvoice_field_mismatch';
  detail: string;
};

export type NormalizeContext = { retailer: string; warn?: (w: KiotVietWarning) => void };

export type KiotVietProduct = {
  retailer: string;
  id: number;
  code: string;
  barcode: string | null;
  name: string;
  fullName: string;
  categoryId: number | null;
  categoryName: string | null;
  unit: string | null;
  masterProductId: number | null;
  masterUnitId: number | null;
  conversionValue: number;
  attributes: { name: string; value: string }[];
  hasVariants: boolean;
  allowsSale: boolean;
  isActive: boolean | null;
  productType: 'normal' | 'combo' | 'service' | null;
  basePrice: number;
  taxRate: number | null;
  weight: number | null;
  inventories: { branchId: number; onHand: number; reserved: number; cost: number | null }[];
  createdAt: Date | null;
  modifiedAt: Date | null;
  isRemoved: boolean;
  raw: unknown;
};

export type KiotVietBranch = {
  retailer: string;
  id: number;
  code: string | null;
  name: string;
  address: string | null;
  phone: string | null;
  isRemoved: boolean;
  modifiedAt: Date | null;
  raw: unknown;
};

export type KiotVietUser = {
  retailer: string;
  id: number;
  userName: string | null;
  name: string | null;
  phone: string | null;
  isRemoved: boolean;
  raw: unknown;
};

export type KiotVietSaleChannel = {
  retailer: string;
  id: number;
  name: string;
  isActive: boolean | null;
  raw: unknown;
};

export type KiotVietBankAccount = {
  retailer: string;
  id: number;
  bankName: string | null;
  accountNumber: string | null;
  description: string | null;
  isRemoved: boolean;
  modifiedAt: Date | null;
  raw: unknown;
};

export type OrderStage = 'draft' | 'confirmed' | 'delivering' | 'completed' | 'cancelled' | 'unknown';
export type InvoiceStage = 'completed' | 'cancelled' | 'processing' | 'undeliverable' | 'unknown';

export type KiotVietCustomer = {
  retailer: string;
  id: number;
  code: string;
  name: string;
  phone: string | null;
  phoneE164: string | null;
  email: string | null;
  address: string | null;
  buyerType: 'individual' | 'organization' | null;
  organization: string | null;
  taxCode: string | null;
  einvoice: {
    /** `buyerNameEInvoice`: tên người mua hàng cho HĐĐT. */
    buyerName: string | null;
    /** `nameEInvoice`: tên hiển thị trên HĐĐT (ô "Tên" ở phần Thông tin xuất hóa đơn; KiotViet không tự chép từ buyerName khi tạo khách). */
    displayName: string | null;
    address: string | null;
    email: string | null;
    phone: string | null;
    idNumber: string | null;
  };
  modifiedAt: Date | null;
  raw: unknown;
};

export type KiotVietOrderItem = {
  productId: number;
  productCode: string | null;
  productName: string | null;
  quantity: number;
  unitPrice: number;
  discount: number;
  note: string | null;
};

export type KiotVietOrder = {
  retailer: string;
  id: number;
  code: string;
  reference: string | null;
  note: string | null;
  status: { code: number | null; name: string | null; stage: OrderStage };
  branchId: number | null;
  customerId: number | null;
  total: number;
  totalPayment: number;
  discount: number;
  purchaseDate: Date | null;
  createdAt: Date | null;
  modifiedAt: Date | null;
  items: KiotVietOrderItem[];
  raw: unknown;
};

export type KiotVietInvoice = {
  retailer: string;
  id: number;
  code: string;
  orderId: number | null;
  /** From `description` "[HL:<reference>] note", like orders; null when the invoice was not made by the app. */
  reference: string | null;
  status: { code: number | null; name: string | null; stage: InvoiceStage };
  total: number;
  totalPayment: number;
  purchaseDate: Date | null;
  raw: unknown;
};

export type Resource = 'products' | 'branches' | 'users' | 'saleChannels' | 'bankAccounts';
export type ResourceRecord = {
  products: KiotVietProduct;
  branches: KiotVietBranch;
  users: KiotVietUser;
  saleChannels: KiotVietSaleChannel;
  bankAccounts: KiotVietBankAccount;
};

export type UpsertResult = { inserted: number; updated: number; skippedStale: number };

export type SyncState = {
  retailer: string;
  resource: Resource;
  cursorAt: Date | null;
  runsSinceFullScan: number;
  lastRunAt: Date | null;
  lastSuccessAt: Date | null;
  lastError: string | null;
};

export interface KiotVietStore {
  upsert<R extends Resource>(resource: R, rows: ResourceRecord[R][]): Promise<UpsertResult>;
  /** Returns how many records moved to removed. */
  markRemoved(resource: Resource, retailer: string, ids: number[], at: Date): Promise<number>;
  /**
   * Marks every non-removed row of (resource, retailer) whose id is not in seenIds, including all rows when
   * seenIds is empty; callers must only call this after a complete scan.
   */
  markMissingRemoved(resource: Resource, retailer: string, seenIds: number[], at: Date): Promise<number>;
  getSyncState(retailer: string, resource: Resource): Promise<SyncState | null>;
  setSyncState(state: SyncState): Promise<void>;
  /** Runs fn under a per-(retailer, resource) lock; null when the lock is already held. */
  withLock<T>(retailer: string, resource: Resource, fn: () => Promise<T>): Promise<T | null>;
}

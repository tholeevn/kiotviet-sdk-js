type Over = Record<string, unknown>;

export function rawProduct(over: Over = {}): Record<string, unknown> {
  return {
    createdDate: '2026-12-01T08:00:00.0000000',
    id: 1001,
    retailerId: 1,
    code: 'SP001',
    barCode: '8930000000001',
    name: 'Kem duong',
    fullName: 'Kem duong 50ml',
    categoryId: 11,
    categoryName: 'Cham soc da',
    allowsSale: true,
    type: 2,
    hasVariants: false,
    basePrice: 150000,
    unit: 'Hop',
    weight: 120,
    conversionValue: 1,
    isActive: true,
    inventories: [{ productId: 1001, branchId: 5, branchName: 'CN1', cost: 90000, onHand: 7, reserved: 1 }],
    ...over,
  };
}

export function rawCustomer(over: Over = {}): Record<string, unknown> {
  return {
    id: 2001,
    code: 'KH001',
    name: 'Nguyen Van A',
    contactNumber: '0912345678',
    email: 'a@example.com',
    address: '1 Pho Hue',
    retailerId: 1,
    branchId: 5,
    type: 0,
    modifiedDate: '2026-12-02T09:00:00.0000000',
    createdDate: '2026-12-01T09:00:00.0000000',
    ...over,
  };
}

export function rawOrder(over: Over = {}): Record<string, unknown> {
  return {
    id: 3001,
    code: 'DH000001',
    purchaseDate: '2026-12-15T10:48:27.2630000',
    branchId: 5,
    customerId: 2001,
    customerCode: 'KH001',
    total: 1000,
    totalPayment: 0,
    discount: 0,
    status: 1,
    statusValue: 'Phiếu tạm',
    retailerId: 1,
    description: '[HL:HL-1] Giao sáng',
    usingCod: false,
    createdDate: '2026-12-15T10:48:27.3270000',
    orderDetails: [
      { productId: 1001, productCode: 'SP001', productName: 'Kem duong', quantity: 1, price: 1000, discount: 0, subTotal: 1000 },
    ],
    ...over,
  };
}

export function rawInvoice(over: Over = {}): Record<string, unknown> {
  return {
    id: 4001,
    code: 'HD000001',
    purchaseDate: '2026-12-15T07:32:13.9970000',
    branchId: 5,
    customerId: 2001,
    orderCode: '',
    total: 2581000,
    totalPayment: 2581000,
    status: 1,
    statusValue: 'Hoàn thành',
    usingCod: false,
    createdDate: '2026-12-15T07:32:13.9970000',
    invoiceDetails: [],
    ...over,
  };
}

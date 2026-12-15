# @hl/kiotviet

Client KiotViet Public API cho Node ≥ 22 (TypeScript, ESM, không có dependency runtime), dùng trong `@hl/api` của Hoàng Loan. Gói này làm ba việc:

- **Đẩy đơn đặt hàng** lên KiotViet. Chỉ tạo **đơn đặt hàng** (`makeInvoice: false`); kế toán chuyển đơn thành hoá đơn (và xuất HĐĐT) trên giao diện KiotViet, app đọc lại bằng `getOrderInvoicing`.
- **Tra/tạo/sửa khách hàng**, kèm thông tin người mua để xuất HĐĐT.
- **Đồng bộ danh mục** (sản phẩm, chi nhánh, người dùng, kênh bán, tài khoản ngân hàng) vào Postgres để ghép sản phẩm.

Package không có cron, route HTTP hay hàng đợi: app tự gắn các hàm vào route và worker của mình. Package **không phát hành HĐĐT**.

Tài liệu liên quan: spec `docs/superpowers/specs/2026-12-15-kiotviet-client-design.md`; tài liệu API đã tách `docs/kiotviet-api/`; kết quả thử với cửa hàng thật `docs/dev-findings.md`.

## Cài đặt

```bash
(cd ../packages/kiotviet-sdk-js && npm install && npm run build)   # dist/ không được commit: phải build trước
npm i file:../packages/kiotviet-sdk-js
npm i pg                       # chỉ khi dùng @hl/kiotviet/postgres
```

```ts
import { createKiotVietClient, syncRetailer } from '@hl/kiotviet';
import { createPostgresStore, kiotvietSchemaSql } from '@hl/kiotviet/postgres';
```

## Lấy client_id / client_secret và thiết lập KiotViet

1. Trên KiotViet: **Thiết lập cửa hàng → Thiết lập kết nối API** để lấy `client_id`, `client_secret`. `retailer` là tên gian hàng (phần trước `.kiotviet.vn`).
2. Truyền qua biến môi trường. **Không commit** thông tin đăng nhập; package không bao giờ ghi secret hay token vào log, lỗi hay DB.
3. Các thiết lập KiotViet cần bật:
   - **Cho phép đặt hàng**; nếu kho không quản lý tồn trên KiotViet thì bật thêm **đặt hàng/bán khi hết tồn**, nếu không đơn bị từ chối ("Đặt hàng quá số lượng cho phép"). `client.getSettings()` cho biết trạng thái.
   - **Hoá đơn điện tử** (HĐĐT) nếu kế toán xuất từ KiotViet.
   - Cửa hàng quản lý khách theo chi nhánh (`manageCustomerByBranch`): tạo khách cần `branchId`.

## Dùng nhanh

```ts
import pg from 'pg';
import { createKiotVietClient, syncRetailer } from '@hl/kiotviet';
import { createPostgresStore } from '@hl/kiotviet/postgres';

const client = createKiotVietClient({
  clientId: process.env.KIOTVIET_CLIENT_ID!,
  clientSecret: process.env.KIOTVIET_CLIENT_SECRET!,
  retailer: process.env.KIOTVIET_RETAILER!,
  defaults: { branchId: 1, soldById: 2, saleChannelId: 3 }, // tuỳ chọn
  onWarning: (w) => console.warn(w.code, w.detail),
});
const store = createPostgresStore(new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 }));
```

Mặc định: `baseUrl` `https://public.kiotapi.com`, `timeoutMs` 30000, `maxRetries` 4 (chỉ GET), `getRateLimit.perHour` 3000. Token tự làm mới khi còn dưới 10 phút; truyền `tokenCache` để dùng chung token giữa các tiến trình.

## Luồng đẩy đơn

```ts
import { KiotVietError } from '@hl/kiotviet';

// 1. Tra hoặc tạo khách (SĐT khớp chính xác)
const found = await client.findCustomers({ phone: '0901234567' });
const customer = found[0] ?? (await client.createCustomer({
  name: 'Nguyễn Văn A', phone: '0901234567', branchId: 1, // cần branchId (input hoặc defaults của cửa hàng)
  einvoice: { buyerType: 'organization', organization: 'Công ty ABC', taxCode: '0312345678', address: '…', email: 'ketoan@abc.vn' },
}));

// 2. Kiểm tra mọi dòng đã ghép sản phẩm, sản phẩm chưa isRemoved và allowsSale (đọc từ bảng đồng bộ hoặc getProduct)

// 3. Tạo đơn, kèm expectedTotal để chặn sai lệch tiền
try {
  const order = await client.createOrder({
    reference: 'HL-2026-000123',               // 1–50 ký tự, không chứa "]"; lưu trong description dạng [HL:<reference>]
    customer: { id: customer.id },
    items: [{ product: { id: 1001 }, quantity: 2, unitPrice: 150_000 }],
    expectedTotal: 300_000,
    note: 'Giao giờ hành chính',
  });
  // 4. Lưu order.id và order.code vào DB của app
} catch (e) {
  if (e instanceof KiotVietError && e.kind === 'uncertain') {
    // Đơn có thể đã tạo: tra theo reference TRƯỚC khi làm gì khác
    const existing = await client.findOrderByReference('HL-2026-000123', { since: startedAt });
  }
  throw e;
}
```

### Quy tắc `uncertain` và chống bấm đôi

- Ghi (`POST`/`PUT`/`DELETE`) **không bao giờ tự gửi lại** (trừ đúng một lần sau `401` với token mới). Lỗi sau khi `POST /orders` đã gửi đi (timeout, mạng, `5xx`) có `kind: 'uncertain'`: **luôn gọi `findOrderByReference(reference, { since })` trước khi thử lại**; không tự thử lại.
- App phải có **khoá chống bấm đôi** của riêng nó (ví dụ unique trên `reference` hoặc trạng thái "đang đẩy" trong DB); KiotViet không tự chặn đơn trùng.
- `createOrder` luôn gửi `makeInvoice: false`. Lớp HTTP chặn mọi ghi vào `/invoices`, `/payments`, `/einvoices` (`kind: 'config'`).
- Không có trường số tiền COD: KiotViet chỉ đặt `usingCod` khi có `delivery`. Phí giao không nằm trong `total`.
- `total` của đơn **không gồm phí giao hàng** và có thể âm. `discount` ở dòng là số tiền (đồng); với `quantity > 1` chưa xác minh là theo đơn vị hay cả dòng, nên hãy luôn truyền `expectedTotal`.

### Kế toán chuyển thành hoá đơn

Kế toán chuyển đơn thành hoá đơn trên KiotViet. App đọc lại:

```ts
const inv = await client.getOrderInvoicing(order.id);
// inv.invoiced, inv.activeInvoice, inv.invoices, inv.warnings
```

### Huỷ đơn

`client.cancelOrder(id, { voidPayments? })` từ chối (`kind: 'conflict'`, `existing` là hoá đơn) khi KiotViet trả về bất kỳ hoá đơn nào chưa huỷ của đơn đó. Việc kiểm tra rồi `DELETE` không nguyên tử: nếu kế toán tạo hoá đơn ngay giữa hai bước thì không tránh được. `404` nghĩa là sai id hoặc sai cửa hàng (đơn đã xoá vẫn đọc ra `status: 4` "Đã hủy"; huỷ lần hai trả `alreadyCancelled: true`).

### Khách hàng

`updateCustomer(id, input)` đọc khách hiện tại trước rồi gửi lại `code`/`name`/`contactNumber`; `type` chỉ đổi khi truyền `einvoice.buyerType`. Tìm theo SĐT là khớp chính xác (dạng `0xxxxxxxxx`).

## Đồng bộ danh mục

Migration (chạy một lần, cùng hệ thống migration của app):

```ts
import { kiotvietSchemaSql } from '@hl/kiotviet/postgres';
await pool.query(kiotvietSchemaSql.up);   // kiotvietSchemaSql.down để gỡ
```

Worker chạy mỗi 15 phút:

```ts
const report = await syncRetailer({ client, store });
// report.resources.products: { mode: 'backfill' | 'incremental' | 'full', fetched, inserted, updated,
//   skippedStale, removed, failed, failures, incomplete, skippedLocked?, error? }
```

- Mặc định `overlapMs` 600000, `fullScanEvery` 96 lần (quét đầy đủ để đối soát). `resetCursor(store, retailer, resource, at)` đặt lại con trỏ (`null` = backfill lại từ đầu).
- Quét đầy đủ chỉ suy ra sản phẩm bị xoá khi số id duy nhất đã thấy bằng `total`. Hạn chế: nếu danh mục đổi trong lúc quét (vừa tạo vừa xoá cân bằng) vẫn có thể đánh lừa kiểm tra này; lần chạy incremental dùng `removedIds` của KiotViet.
- `withLock` của bản Postgres giữ một kết nối suốt lần chạy: pool cần **tối thiểu 2 kết nối**.
- Hạn mức GET (3000 lượt/giờ) tính **theo từng tiến trình**: worker, script backfill mỗi cái có giới hạn riêng.
- Tồn kho trong bảng chỉ để tham khảo, không dùng để chặn đơn.

### Bảng ghép sản phẩm (ví dụ, nằm ở app)

```sql
CREATE TABLE app_product_map (
  hl_sku        text PRIMARY KEY,
  kv_product_id bigint NOT NULL,
  retailer      text   NOT NULL
);
-- Dùng bảng đồng bộ để kiểm tra trước khi đẩy đơn: sản phẩm tồn tại, chưa bị xoá (is_removed) và đang cho bán.
```

## Lỗi

`KiotVietError` có `kind` (`auth`, `forbidden`, `not_found`, `bad_request`, `rate_limited`, `server`, `network`, `uncertain`, `conflict`, `validation`, `unsupported`, `payload`, `config`, `unknown`), `httpStatus`, `endpoint`, `raw`. Lỗi nghiệp vụ của KiotViet là HTTP 420 → `bad_request`.

## Giới hạn đã biết

- Chưa xác minh trên cửa hàng thật: dòng thuế trên đơn; trạng thái đơn khác 1 ("Phiếu tạm") và 4 ("Đã hủy"); liên kết hoá đơn ↔ đơn; trường HĐĐT của khách ngoài `emailEInvoice`; khoá của thanh toán trước (`prepayment`). Chi tiết ở `docs/dev-findings.md`.
- Tồn trong bảng đồng bộ chỉ để tham khảo.
- Hạn mức GET tính theo từng tiến trình.
- Package không phát hành HĐĐT.

## Phát triển và kiểm thử

```bash
npx vitest run && npx tsc --noEmit && npm run build
```

- Test tích hợp Postgres chỉ chạy khi có `KIOTVIET_TEST_DATABASE_URL`.
- Test API thật **chỉ đọc**, chỉ chạy khi có `KIOTVIET_CLIENT_ID`:

```bash
KIOTVIET_CLIENT_ID=… KIOTVIET_CLIENT_SECRET=… KIOTVIET_RETAILER=<cửa hàng thử> npx vitest run test/integration.live.test.ts
```

# @hl/kiotviet

Client KiotViet Public API cho Node ≥ 22 (TypeScript, ESM, không có dependency runtime), dùng trong `@hl/api` của Hoàng Loan. Gói này làm ba việc:

- **Tạo hoá đơn bán thường** (`createInvoice`, `POST /invoices`): không giao hàng, không thu hộ; `payment` là số đã thu bằng chuyển khoản vào một tài khoản ngân hàng, bỏ `payment` thì tiền thu 0 (khách còn nợ cả hóa đơn); `amount: 0` cũng thu 0 nhưng vẫn gửi phương thức chuyển khoản + tài khoản. HĐĐT vẫn xuất trên giao diện KiotViet. Vẫn có **đơn đặt hàng** (`createOrder`, `makeInvoice: false`) và `getOrderInvoicing` cho đơn tạm cũ.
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
import { createPostgresStore, kiotvietMigration } from '@hl/kiotviet/postgres';
```

## Lấy client_id / client_secret và thiết lập KiotViet

1. Trên KiotViet: **Thiết lập cửa hàng → Thiết lập kết nối API** để lấy `client_id`, `client_secret`. `retailer` là tên gian hàng (phần trước `.kiotviet.vn`).
2. Truyền qua biến môi trường. **Không commit** thông tin đăng nhập; package không bao giờ ghi secret hay token vào log, lỗi hay DB.
3. Các thiết lập KiotViet cần bật:
   - **Cho phép đặt hàng**; nếu kho không quản lý tồn trên KiotViet thì bật thêm **đặt hàng/bán khi hết tồn**, nếu không đơn bị từ chối ("Đặt hàng quá số lượng cho phép"). `client.getSettings()` cho biết trạng thái.
   - **Hoá đơn điện tử** (HĐĐT) nếu kế toán xuất từ KiotViet.
   - Tạo khách luôn cần `branchId` (input hoặc `defaults.branchId`): cửa hàng thử nghiệm đòi `branchId` kể cả khi `manageCustomerByBranch` tắt.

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
const reference = 'HL-2026-000123';           // 1–50 ký tự, không chứa "]"; lưu trong description dạng [HL:<reference>]
const startedAt = new Date();                  // trước khi gửi
const input = {
  reference,
  customer: { id: customer.id },
  items: [{ product: { id: 1001 }, quantity: 2, unitPrice: 150_000 }],
  expectedTotal: 300_000,
  note: 'Giao giờ hành chính',
};
let order;
try {
  order = await client.createOrder(input);
} catch (e) {
  // Chỉ `uncertain` cần tra cứu (đơn có thể đã tạo). `network`/`auth` ở bước lấy token nghĩa là chưa gửi gì.
  if (!(e instanceof KiotVietError) || e.kind !== 'uncertain') throw e;
  // Lùi 5 phút so với lúc bắt đầu gửi (lệch đồng hồ, spec §7.4)
  const since = new Date(startedAt.getTime() - 5 * 60_000);
  const found = await client.findOrderByReference(reference, { since });
  if (found.length > 0) order = found[0];            // đơn đã tồn tại: dùng lại, KHÔNG gửi lại
  else order = await client.createOrder(input);      // không thấy: chỉ gửi lại một lần, cùng reference
}
// 4. Lưu order.id và order.code vào DB của app
```

Tạo khách (`createCustomer`) cũng có thể trả `uncertain` (đã gửi nhưng không đọc được phản hồi): tra lại bằng `findCustomers({ phone })` hoặc `findCustomers({ code })` rồi mới thử lại, đừng tạo mới ngay. `findCustomers({ code })` khớp chính xác mã (đã cắt khoảng trắng).

### Quy tắc `uncertain` và chống bấm đôi

- Ghi (`POST`/`PUT`/`DELETE`) **không bao giờ tự gửi lại** (trừ đúng một lần sau `401` với token mới). Với hoá đơn: lỗi `uncertain` sau `POST /invoices` thì gọi `findInvoiceByReference(reference, { since, customerId })` trước khi thử lại. Lỗi sau khi `POST /orders` đã gửi đi (timeout, mạng, `5xx`) có `kind: 'uncertain'`: **luôn gọi `findOrderByReference(reference, { since })` trước khi thử lại** (`since` = lúc bắt đầu gửi trừ 5 phút); không tự thử lại. Phản hồi 2xx không phải JSON của một lệnh ghi cũng là `uncertain`. `raw` của lỗi `uncertain` chỉ giữ vài trường (id, code, ...) để không lộ dữ liệu khách.
- App phải có **khoá chống bấm đôi** của riêng nó (ví dụ unique trên `reference` hoặc trạng thái "đang đẩy" trong DB); KiotViet không tự chặn đơn trùng.
- `createOrder` luôn gửi `makeInvoice: false`. Lớp HTTP chỉ cho đúng một lệnh ghi hoá đơn: `POST /invoices` (tạo). Sửa / xoá hoá đơn và mọi ghi vào `/payments`, `/einvoices` vẫn bị chặn (`kind: 'config'`).
- `createInvoice` không gửi `purchaseDate`, `deliveryDetail`, `orderId`; gửi `totalPayment` (0 khi không có `payment` hoặc `amount: 0`; khi có `payment` thì kèm `method: 'Transfer'`, `accountId`, kể cả 0 đồng), `usingCod: false`, `description` `[HL:<reference>]`. Chưa thử trên cửa hàng thật (xem `docs/dev-findings.md`).
- Không có trường số tiền COD: KiotViet chỉ đặt `usingCod` khi có `delivery`. Phí giao không nằm trong `total`.
- `total` của đơn **không gồm phí giao hàng** và có thể âm. `discount` ở dòng là số tiền (đồng); với `quantity > 1` chưa xác minh là theo đơn vị hay cả dòng, nên hãy luôn truyền `expectedTotal`.

### Kế toán chuyển thành hoá đơn

Kế toán chuyển đơn thành hoá đơn trên KiotViet. App đọc lại:

```ts
const inv = await client.getOrderInvoicing(order.id);
// inv.invoiced, inv.activeInvoice, inv.invoices, inv.warnings
```

### Huỷ đơn

`client.cancelOrder(id, { voidPayments? })` từ chối (`kind: 'conflict'`, `existing` là hoá đơn) khi KiotViet trả về bất kỳ hoá đơn nào chưa huỷ của đơn đó. Thêm chốt theo trạng thái đơn: chỉ `DELETE` khi đơn ở `draft` hoặc `confirmed`; `cancelled` trả `alreadyCancelled: true`; `delivering`, `completed`, `unknown` bị từ chối với `kind: 'conflict'` (`existing` là đơn) và không gửi `DELETE`, vì liên kết hoá đơn ↔ đơn chưa xác minh nên danh sách hoá đơn rỗng chưa đủ làm bằng chứng. `getOrderInvoicing` cảnh báo `completed_without_invoice` khi đơn `completed` mà không thấy hoá đơn. Việc kiểm tra rồi `DELETE` không nguyên tử: nếu kế toán tạo hoá đơn ngay giữa hai bước thì không tránh được. `404` nghĩa là sai id hoặc sai cửa hàng (đơn đã xoá vẫn đọc ra `status: 4` "Đã hủy"; huỷ lần hai trả `alreadyCancelled: true`).

### Khách hàng

`updateCustomer(id, input)` đọc khách hiện tại trước rồi gửi lại `code`/`name`, `contactNumber` (chỉ khi khách hiện có SĐT) và **các trường HĐĐT hiện có** (`type`, `organization`, `taxCode`, `addressEInvoice`, `emailEInvoice`, ... chỉ trường khác null) cùng với thay đổi của bạn, vì chưa xác minh PUT có xoá trường bị bỏ qua hay không. Sau PUT, client đọc lại `GET /customers/{id}`, so `buyerType`, `organization`, `taxCode`, địa chỉ và email HĐĐT với giá trị mong đợi; lệch thì gọi `onWarning` với `einvoice_field_mismatch` (chỉ tên trường). Kết quả trả về là bản ghi đọc lại. Tìm theo SĐT là khớp chính xác (dạng `0xxxxxxxxx`), tìm theo mã cũng khớp chính xác.

## Đồng bộ danh mục

Migration: package đưa SQL theo **danh sách đánh số** (`kiotvietMigrations`, hiện có `0001_initial`). App chạy trong hệ thống migration của mình, **mỗi file migration của app trỏ đúng một số**:

```ts
// packages/shared/src/db/migrations/<timestamp>_kiotviet_tables.ts
import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { kiotvietMigration } from '@hl/kiotviet/postgres';

const m = kiotvietMigration('0001_initial');
export const migration: Migration = {
  async up(db: Kysely<unknown>) { await sql.raw(m.up).execute(db); },
  async down(db: Kysely<unknown>) { await sql.raw(m.down).execute(db); },
};
```

- Migration đã phát hành **không bao giờ sửa** (test chốt hash của từng bản). Khi package thêm `0002_…`, app thêm một file migration mới trỏ `kiotvietMigration('0002_…')`; database đã chạy `0001` chỉ chạy phần mới.
- `kiotvietMigration(id)` ném `KiotVietError` kind `config` nếu bản package đang cài không có id đó (ví dụ app trỏ `0002` nhưng chưa nâng package).
- SQL không ghi tên schema và không `GRANT`: chạy trong `search_path` của app, cấp quyền bằng `grantAppRole` như các bảng khác. Áp `up` theo thứ tự danh sách; gỡ bằng `down` theo thứ tự ngược.

Worker chạy mỗi 15 phút:

```ts
const report = await syncRetailer({ client, store });
// report.resources.products: { mode: 'backfill' | 'incremental' | 'full', fetched, inserted, updated,
//   skippedStale, removed, failed, failures, incomplete, skippedLocked?, error? }
```

- Mặc định `overlapMs` 600000, `fullScanEvery` 96 lần (quét đầy đủ để đối soát). `resetCursor(store, retailer, resource, at)` đặt lại con trỏ (`null` = backfill lại từ đầu).
- Quét đầy đủ chỉ suy ra sản phẩm bị xoá khi số id duy nhất đã thấy đạt (>=) `total` của trang đầu và mọi trang báo cùng một `total`. Lần chạy incremental thấy ít id hơn `total` của trang đầu thì `incomplete: true` và **không dời con trỏ**. Hạn chế: nếu danh mục đổi trong lúc quét (vừa tạo vừa xoá cân bằng) vẫn có thể đánh lừa kiểm tra này; lần chạy incremental dùng `removedIds` của KiotViet.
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

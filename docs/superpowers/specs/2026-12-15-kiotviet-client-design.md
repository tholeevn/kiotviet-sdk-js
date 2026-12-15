# Thiết kế: `@hl/kiotviet` — client KiotViet Retail để đẩy đơn đặt hàng và đồng bộ danh mục

Ngày: 2026-12-15 · Trạng thái: chờ duyệt

Tài liệu API gốc: `https://www.kiotviet.vn/huong-dan-su-dung-kiotviet/retail-ket-noi-api/public-api/` (bản cập nhật 20/10/2026, một trang ~280k ký tự). Bước đầu của kế hoạch là tách trang này thành `docs/kiotviet-api/` (mỗi mục một file), giống `docs/viettelpost-api/` và `docs/pancake-api/`.

## 1. Mục đích và lý do

Quy trình của doanh nghiệp (`HoangLoan/app`, xem spec `@hl/pancake` §1):

- Sales chốt đơn trên Pancake POS. CSKH tái chốt đơn trên `HoangLoan/app`.
- **KiotViet chỉ dùng để tạo hoá đơn**: app đẩy đơn sang KiotViet. Hoá đơn KiotViet dùng để **ghi nhận doanh thu** và làm cơ sở **phát hành hoá đơn điện tử (HĐĐT)**.

Package này gom mọi hiểu biết về KiotViet Public API vào một chỗ: token 24 giờ, header `Retailer`, các chỗ tài liệu viết sai chính tả (`surchages`, `listaddcutomers`), tên trường đánh dấu xoá khác nhau giữa các endpoint (`removeId` / `removeIds` / `removedIds`), thiết lập cửa hàng ảnh hưởng tới API. Nhờ vậy `HoangLoan/app` chỉ làm việc với hàm và kiểu dữ liệu sạch.

Bối cảnh đã chốt với người dùng:

- **Luồng hai bước (người dùng chọn "B")**: khi đơn được chốt, app tạo **đơn đặt hàng** trên KiotViet. **Kế toán tự quyết định thời điểm** chuyển đơn đó thành hoá đơn.
- **Package chỉ đẩy đơn đặt hàng, không tạo hoá đơn** (người dùng chốt 2026-12-15). Kế toán xử lý đơn thành hoá đơn **ngay trên giao diện KiotViet**. App chỉ **đọc** trạng thái đơn và các hoá đơn gắn với đơn để biết đơn đã được xuất hoá đơn chưa.
- **Đơn trong app không đổi sau khi đã đẩy sang KiotViet** (người dùng xác nhận). Vì vậy không cần sửa đơn trên KiotViet; hoá đơn kế toán xuất từ đơn KiotViet đúng bằng đơn của app.
- **Có cửa hàng KiotViet để thử.** Trên đó chỉ được tạo (và huỷ) đơn đặt hàng, **không xuất hoá đơn** (người dùng chốt).
- **HĐĐT phát hành trong KiotViet.** Public API **không có hàm phát hành HĐĐT** (đã đọc toàn bộ tài liệu; mục 2.28.1 `PUT /einvoices/info` chỉ để ghi ngược kết quả của hoá đơn phát hành ở hệ thống khác). Việc phát hành do thiết lập "Tự động/Mặc định phát hành HĐĐT" của KiotViet, hoặc kế toán phát hành hàng loạt trên web KiotViet. Package chỉ lo cho đơn gắn với khách **có đủ thông tin người mua** (qua hồ sơ khách hàng KiotViet), để hoá đơn kế toán xuất từ đơn có đủ dữ liệu phát hành HĐĐT.
- **Ghép sản phẩm giống `@hl/pancake` (người dùng chọn "A")**: package kéo danh mục sản phẩm KiotViet vào bảng riêng `kiotviet_*` trong Postgres, qua interface lưu trữ + bản Postgres. **App tự ghép** sản phẩm của mình với `kiotviet_products`. Cập nhật bằng **đồng bộ định kỳ**; webhook KiotViet để giai đoạn sau.

## 2. Mục tiêu

1. **Client** có type cho KiotViet Public API: tự lấy và làm mới token, gửi header `Retailer`, thử lại an toàn, giới hạn tốc độ.
2. **Đơn đặt hàng**: tạo, xem, tìm lại theo mã tham chiếu của app, huỷ (khi chưa xuất hoá đơn).
3. **Đọc hoá đơn của một đơn** (chỉ đọc): đơn đã được kế toán xuất hoá đơn chưa, hoá đơn nào, trạng thái gì.
4. **Khách hàng (gọi trực tiếp, không đồng bộ)**: tìm theo SĐT/mã, tạo, cập nhật — kèm **thông tin xuất HĐĐT** (loại khách, MST, tên đơn vị, địa chỉ, email nhận HĐĐT).
5. **Đồng bộ danh mục vào Postgres**: sản phẩm (kèm đơn vị tính, thuộc tính, tồn theo chi nhánh), chi nhánh, nhân viên, kênh bán, tài khoản ngân hàng. Backfill và đối soát dùng chung một hàm; xử lý bản ghi bị xoá.
6. **Đọc thiết lập cửa hàng** (`GET /settings`) và danh sách thuế (`GET /tax/detail`) để app kiểm tra điều kiện trước khi đẩy đơn.

**Phạm vi đợt này: chỉ làm package.** Tích hợp vào `HoangLoan/app` (migration, worker, bảng ghép sản phẩm, nút đẩy đơn) làm ở kế hoạch riêng; README có ví dụ.

## 3. Không làm (non-goals)

- **Tạo, huỷ hoá đơn, ghi nhận thanh toán hoá đơn** (`POST /invoices`, `DELETE /invoices`, `POST /payments`) và `makeInvoice` trên đơn. Kế toán làm trên KiotViet.
- **Sửa đơn đặt hàng** (`PUT /orders/{id}`): đơn trong app không đổi sau khi đẩy.
- **Phát hành HĐĐT** hay gọi API của nhà cung cấp HĐĐT (MISA, VNPT, Viettel, FPT). Không làm `PUT /einvoices/info`.
- **Webhook KiotViet** (đăng ký, xác thực `X-Hub-Signature`, xử lý sự kiện). Giai đoạn sau.
- **Đồng bộ đơn đặt hàng, hoá đơn, khách hàng vào Postgres.** App lưu id/mã KiotViet của đơn nó tạo, và gọi `getOrderInvoicing` khi cần biết đơn đã xuất hoá đơn chưa. Khách hàng tra trực tiếp qua API *(quyết định của tôi — lý do ở §6.3)*.
- Ghi ngược danh mục: tạo/sửa sản phẩm, nhóm hàng, bảng giá, tồn kho, nhập hàng, chuyển hàng.
- Voucher, coupon, QR thanh toán, sổ quỹ, trả hàng, nhà cung cấp.
- **Ghép sản phẩm/khách hàng với dữ liệu của app**: nghiệp vụ của app. Package không biết schema của app.
- Lập lịch, route HTTP, plugin Fastify, giao diện cho kế toán.
- Nhiều cửa hàng KiotViet (nhiều `Retailer`) trong một client. Một client = một cửa hàng; schema vẫn có cột `retailer` để không chặn đường sau này.

## 4. Anti-goals (chạy được nhưng vẫn coi là hỏng)

- **Tạo trùng đơn** trên KiotViet (retry, timeout, người dùng bấm hai lần). Đơn trùng dễ thành hoá đơn trùng = doanh thu ghi hai lần, có thể phát hành hai HĐĐT. Package **không bao giờ tự gửi lại** `POST`/`DELETE` khi không chắc request trước đã bị từ chối.
- **Đơn KiotViet sai tiền**: tổng tiền, chiết khấu, thuế trên đơn KiotViet khác với đơn của app mà không ai biết. Kế toán xuất hoá đơn từ đơn KiotViet, nên sai ở đây là sai doanh thu và sai HĐĐT.
- **Huỷ một đơn đã được xuất hoá đơn** từ app.
- **Bước chạy thử tạo hoá đơn** trên bất kỳ cửa hàng nào, hoặc tạo đơn trên cửa hàng thật.
- **Mất sản phẩm âm thầm**: sản phẩm có trên KiotViet nhưng sau một lượt đối soát thành công vẫn không có trong `kiotviet_products`; hoặc sản phẩm đã xoá trên KiotViet vẫn hiện là còn bán, khiến app ghép vào một mã chết.
- Ghi `client_secret`, access token ra log, lỗi hoặc cột `raw`.
- Kiểu dữ liệu công khai lộ tên trường KiotViet (`orderDetails`, `surchages`, `makeInvoice`…). Dữ liệu gốc chỉ nằm trong trường/cột `raw`.
- Đồng bộ ăn hết hạn mức 5000 GET/giờ của cửa hàng, làm hỏng các kết nối KiotViet khác (sàn TMĐT, app khác dùng chung).

## 5. Ràng buộc

- TypeScript strict, ESM, build `tsc` ra `dist/` + `.d.ts`; **Node ≥ 22**; **không có dependency runtime**. Dùng `fetch` có sẵn, `AbortSignal.timeout`. Test bằng `vitest`. Cấu hình (`tsconfig`, `vitest.config.ts`, `.gitignore`) theo mẫu `@hl/pancake`.
- Thư mục `/Users/tho.le/Projects/packages/kiotviet-sdk-js` (git repo, chưa có commit). Tên package `@hl/kiotviet`. App cài bằng `file:` hoặc chép vào `packages/` của monorepo.
- `HoangLoan/app`: Postgres 16, Kysely 0.29, `pg` 8; migration chạy bằng tài khoản chủ rồi `grantAppRole`. Bản Postgres nhận pool tương thích `pg.Pool` (như `@hl/pancake` §7.1), không phụ thuộc Kysely.
- **SRS HoangLoan §5.5**: không đưa dữ liệu khách hàng thật hay secret vào phiên làm việc với AI. Fixture là dữ liệu giả, hoặc dữ liệu thật đã xoá thông tin cá nhân **trước khi** ghi file. Người dùng tự chạy script với secret thật.
- **SRS §5 (xoá dữ liệu khách theo yêu cầu trong 20 ngày)**: package không lưu bản sao khách hàng nào (§6.3), nên không cần cơ chế xoá như pancake.
- Xác thực KiotViet:
  - `POST https://id.kiotviet.vn/connect/token`, `Content-Type: application/x-www-form-urlencoded`, body `scopes=PublicApi.Access&grant_type=client_credentials&client_id=…&client_secret=…`.
  - Trả `{ access_token, expires_in: 86400, token_type: "Bearer" }` — token sống 24 giờ.
  - Mọi lời gọi khác: `Retailer: <tên cửa hàng>` + `Authorization: Bearer <token>`. Base URL `https://public.kiotapi.com`.
- Hạn mức: **5000 GET/giờ**. Tài liệu không nêu hạn mức cho ghi.
- Phân trang: `pageSize` (mặc định 20, tối đa 100), `currentItem` (vị trí bắt đầu), `orderBy`, `orderDirection` (`Asc`/`Desc`), `lastModifiedFrom`. Response `{ total, pageSize, data, removeId|removeIds|removedIds }`.
- **Không có trường nào để đặt mã riêng cho đơn hay hoá đơn khi tạo** — mã do KiotViet sinh. Không có khoá idempotency.
- Tài liệu **không đánh dấu trường bắt buộc** và **không mô tả định dạng lỗi**. Mọi giả định về hai điểm này phải xác minh (§8).
- Thiết lập cửa hàng ảnh hưởng API: tắt "Cho phép đặt hàng" thì API đơn đặt hàng báo không bật; `AllowOrderWhenOutStock` quyết định có đặt được hàng hết tồn không. Khi kế toán xuất hoá đơn, KiotViet **trừ tồn kho** chi nhánh và áp `AllowSellWhenOutStock`.

## 6. Các cách đã cân nhắc

### 6.1 Thời điểm tạo hoá đơn

| | Cách | Đánh đổi |
|---|---|---|
| A | `POST /orders` với `makeInvoice: true` — đơn và hoá đơn cùng lúc | Một lời gọi; nhưng doanh thu ghi trước khi khách nhận hàng, đơn hoàn phải huỷ hoá đơn (và có thể đã phát hành HĐĐT). |
| **B** | **Tạo đơn đặt hàng trước; hoá đơn tạo từ đơn khi kế toán quyết định** | Doanh thu đúng thực tế, ít phải huỷ; app phải lưu id đơn KiotViet. |

**Người dùng chọn B**, thời điểm do kế toán quyết định.

Trong B có hai cách tạo hoá đơn:

| | Cách | Đánh đổi |
|---|---|---|
| B1 | Package có `createInvoiceFromOrder`, app gọi khi kế toán bấm nút | Kế toán làm trong app; package phải chống hoá đơn trùng, dựng body hoá đơn, và phải thử ghi hoá đơn trên API thật. |
| **B2** | **Kế toán chuyển đơn thành hoá đơn trên giao diện KiotViet; package chỉ đọc lại** | Package gọn, không ghi doanh thu; kế toán làm việc trên KiotViet như thường. |

**Người dùng chọn B2.** `createOrder` luôn gửi `makeInvoice: false` tường minh (không dựa vào mặc định của KiotViet).

### 6.2 Tổ chức package và dữ liệu danh mục

| | Cách | Đánh đổi |
|---|---|---|
| **A** | **Giống `@hl/pancake`: client + `syncRetailer` + interface `KiotVietStore` + bản Postgres (`@hl/kiotviet/postgres`) + SQL tạo bảng; đối soát định kỳ** | Nhiều code nhất; app đọc thẳng bảng để ghép, vận hành giống pancake. |
| B | Chỉ client (`iterateProducts`), app tự lưu | Nhẹ; app phải viết lại phần đồng bộ pancake đã có. |
| C | A + webhook KiotViet | Gần thời gian thực, biết khi kế toán huỷ hoá đơn trên KiotViet; cần đăng ký webhook, chữ ký (tài liệu mơ hồ), URL HTTPS công khai. |

**Người dùng chọn A.** C để giai đoạn sau.

### 6.3 Khách hàng: đồng bộ hay tra trực tiếp *(quyết định của tôi)*

Ban đầu tôi đề xuất kéo cả khách hàng về `kiotviet_customers`. Khi viết thiết kế, tôi đổi sang **tra trực tiếp** (`GET /customers?contactNumber=…`) vì:

- app chỉ cần khách KiotViet tại thời điểm đẩy đơn, cho đúng một SĐT — một lời gọi GET;
- bản sao khách hàng là dữ liệu cá nhân, kéo theo nghĩa vụ xoá theo SRS §5 (danh sách chặn như pancake §7.8) — không đáng với nhu cầu này;
- khách do chính app tạo lên KiotViet thì app đã giữ id.

Nếu sau này cần báo cáo theo khách KiotViet, thêm resource `customers` vào `syncRetailer` là việc nối tiếp, không phá thiết kế.

## 7. Thiết kế

### 7.1 Hình thức package

- `exports`: `.` (client, đồng bộ, chuẩn hoá, kiểu, `KiotVietStore`, `createMemoryStore`) và `./postgres` (`createPostgresStore`, `kiotvietMigrations`, `kiotvietMigration`). `pg` chỉ là dev dependency để lấy kiểu.
- Mọi kiểu công khai dùng tên tiếng Anh camelCase của package; tiền là **số nguyên đồng** (KiotViet trả `decimal` → làm tròn tới đồng; nếu gặp phần lẻ khác 0 thì giữ `raw` và ghi cảnh báo vào kết quả, không ném lỗi); thời gian là `Date`.

### 7.2 Client và token

```ts
const kv = createKiotVietClient({
  clientId: process.env.KIOTVIET_CLIENT_ID!,
  clientSecret: process.env.KIOTVIET_CLIENT_SECRET!,
  retailer: process.env.KIOTVIET_RETAILER!,      // tên cửa hàng, dùng cho header Retailer
  defaults?: {                                   // dùng khi lời gọi không truyền
    branchId?: number; soldById?: number; saleChannelId?: number;
  },
  baseUrl?: string,                              // mặc định https://public.kiotapi.com
  tokenUrl?: string,                             // mặc định https://id.kiotviet.vn/connect/token
  timeoutMs?: number,                            // mặc định 30000
  maxRetries?: number,                           // GET, mặc định 4
  getRateLimit?: { perHour: number },            // mặc định 3000 — chừa ~40% cho kết nối khác
  fetch?: typeof fetch,
  now?: () => Date,
  onWarning?: (w: KiotVietWarning) => void,
});
```

- **Token**: lấy lười ở lời gọi đầu tiên, giữ trong bộ nhớ, làm mới khi còn < 10 phút. Nhiều lời gọi song song cùng chờ **một** request token (single-flight). Gặp `401` ở API → bỏ token, lấy token mới, gửi lại **một lần** — áp dụng cho cả ghi, vì `401` nghĩa là request chưa được xử lý. `401` lần hai → `KiotVietError` `kind: 'auth'`.
- Tuỳ chọn `tokenCache?: { get(): Promise<CachedToken|null>; set(t): Promise<void> }` để app dùng chung token giữa nhiều tiến trình (ví dụ Redis). Mặc định chỉ trong bộ nhớ.
- `client_secret` và token không bao giờ xuất hiện trong lỗi, log, `raw`.
- **Thử lại**: chỉ GET, khi `429`, `5xx`, lỗi mạng/timeout; chờ `Retry-After` nếu có, nếu không thì 1, 2, 4, 8 giây có jitter.
- **Ghi (`POST`/`DELETE`) không bao giờ tự thử lại** (trừ trường hợp `401` ở trên). Timeout, lỗi mạng hoặc `5xx` khi ghi → `KiotVietError` `kind: 'uncertain'`: request có thể đã được xử lý; app phải tra lại trước khi gửi lại (§7.4).
- **Giới hạn tốc độ GET phía client**: cửa sổ trượt 1 giờ theo `getRateLimit.perHour`; hết hạn mức thì chờ (tôn trọng `signal`), không ném lỗi. Bộ đếm nằm trong bộ nhớ của tiến trình; README ghi rõ là nhiều tiến trình thì mỗi tiến trình một hạn mức.
- Tuỳ chọn header `Partner` (tài liệu nhắc `MyKiot`, `KVSync`) **không dùng**.

### 7.3 Các hàm của client

Đọc:

| Hàm | Endpoint |
|---|---|
| `getSettings()` | `GET /settings` → `{ allowOrderWhenOutOfStock, allowSellWhenOrderOutOfStock, allowSellWhenOutOfStock, manageCustomerByBranch }` |
| `listTaxes()` | `GET /tax/detail` → `{ taxId, name, rate, method: 'deduction' \| 'direct' }[]` |
| `iterateProducts(q)`, `getProduct(id)`, `getProductByCode(code)` | `GET /products`, `/products/{id}`, `/products/code/{code}` |
| `iterateBranches(q)`, `iterateUsers(q)`, `iterateSaleChannels(q)`, `iterateBankAccounts(q)` | `GET /branches`, `/users`, `/salechannel`, `/BankAccounts` |
| `findCustomers({ phone? , code? })`, `getCustomer(id)` | `GET /customers?contactNumber=…` / `?code=…`, `/customers/{id}` |
| `getOrder(id)`, `getOrderByCode(code)`, `listOrders(q)` | `GET /orders/{id}`, `/orders/code/{code}`, `/orders` |
| `getInvoice(id)`, `getInvoiceByCode(code)`, `listInvoices(q)` | `GET /invoices/{id}`, `/invoices/code/{code}`, `/invoices` (có `orderId`) |

- `iterate*` là `AsyncIterable` theo trang, đi hết theo `total`/`currentItem`; trả cả danh sách id bị xoá của từng trang (chuẩn hoá ba cách viết `removeId`/`removeIds`/`removedIds` về `removedIds`).

Ghi:

| Hàm | Endpoint |
|---|---|
| `createCustomer(input)`, `updateCustomer(id, input)` | `POST /customers`, `PUT /customers/{id}` |
| `createOrder(input)` | `POST /orders` |
| `cancelOrder(id, { voidPayments })` | `DELETE /orders/{id}?IsVoidPayment=…` |

Tiện ích đọc:

| Hàm | Làm gì |
|---|---|
| `findOrderByReference(reference, { since })` | §7.4 |
| `getOrderInvoicing(orderId)` | `GET /orders/{id}` + `GET /invoices?orderId=…` → `{ order, invoices, activeInvoice, invoiced: boolean }`. `activeInvoice` = hoá đơn chưa huỷ (nếu nhiều hơn một → `warnings: ['multiple_active_invoices']`). |

### 7.4 Đơn đặt hàng và chống tạo trùng

**Mã tham chiếu của app.** Vì không đặt được mã riêng, `createOrder` bắt buộc có `reference` (mã đơn của app, ví dụ `HL-000123`, ≤ 50 ký tự, không chứa `]`). Package ghi vào **đầu** `description` của đơn KiotViet dạng `[HL:HL-000123] <ghi chú>` và đọc ngược ra khi chuẩn hoá (`KiotVietOrder.reference`).

```ts
type CreateOrderInput = {
  reference: string;
  branchId?: number;                 // mặc định defaults.branchId; thiếu cả hai → lỗi 'validation'
  soldById?: number; saleChannelId?: number;
  purchaseDate?: Date;               // mặc định now()
  customer: { id: number } | { code: string };   // khách phải có sẵn trên KiotViet (findCustomers/createCustomer)
  items: Array<{
    product: { id: number } | { code: string };
    quantity: number;                // > 0, cho phép lẻ
    unitPrice: number;               // đồng, giá trước chiết khấu dòng
    discount?: number;               // đồng/đơn vị, theo nghĩa `discount` của KiotViet (§8)
    note?: string;
    taxId?: number;                  // mã thuế KiotViet (§8: có cần gửi không)
  }>;
  orderDiscount?: number;            // đồng
  note?: string;
  delivery?: {
    receiver: string; phone: string; address: string;
    locationName?: string; wardName?: string;
    fee?: number; trackingCode?: string; partnerCode?: string;
    weightGrams?: number; codAmount?: number;
  };
  prepayment?: { amount: number; method: 'cash' | 'card' | 'transfer'; bankAccountId?: number };
  expectedTotal?: number;            // tổng tiền app tính (đồng), để so với tổng KiotViet trả về
};
```

- `createOrder` **kiểm tra trước khi gửi** (không gọi API): có `reference`, `items` không rỗng, số lượng > 0, tiền là số nguyên không âm. Không tự tra trùng — app gọi `findOrderByReference` khi cần (dưới đây), để tránh mỗi lần tạo tốn thêm GET.
- Trả `CreatedOrder = { id, code, reference, status, total, warnings, raw }`.
- **So tổng tiền**: có `expectedTotal` mà `total` KiotViet trả về khác → `warnings: ['total_mismatch']`. Package **không** tự huỷ đơn; app báo người phụ trách kiểm tra trước khi kế toán xuất hoá đơn. README khuyên luôn truyền `expectedTotal`.
- **Trạng thái đơn** chuẩn hoá thành `{ code, name, stage }`, `stage` ∈ `'draft' | 'confirmed' | 'delivering' | 'completed' | 'cancelled' | 'unknown'`. Bảng mã → `stage` lấy từ dữ liệu thật (§8); mã lạ → `'unknown'`, không ném lỗi.
- `findOrderByReference(reference, { since })`: `GET /orders` với `lastModifiedFrom = since` (bắt buộc — tránh quét cả lịch sử), lọc theo tiền tố `description`. Trả `KiotVietOrder[]` (mảng, để lộ ra trùng nếu đã lỡ có).
- **Quy tắc cho app** (README): khi `createOrder` ném `kind: 'uncertain'`, gọi `findOrderByReference(ref, { since: lúc bắt đầu gửi − 5 phút })`; có kết quả → dùng nó; không có → mới gửi lại. Package không tự làm vòng này *(quyết định của tôi — app mới biết lúc nào an toàn và cần giữ khoá phía app chống bấm đôi)*.

- App giữ khoá theo đơn của app (cột trạng thái "đang đẩy" / advisory lock) để hai request không cùng đẩy một đơn. README có ví dụ.

**Hoá đơn (chỉ đọc).** `getOrderInvoicing(orderId)` cho app biết đơn đã được kế toán xuất hoá đơn chưa. Hoá đơn chuẩn hoá thành `KiotVietInvoice = { id, code, orderId, status: { code, name, stage: 'completed' | 'cancelled' | 'processing' | 'undeliverable' | 'unknown' }, total, totalPayment, purchaseDate, raw }` (mã trạng thái theo payload webhook trong tài liệu: 1 hoàn thành, 2 đã huỷ, 3 đang xử lý, 5 không giao được — xác minh ở §8). App gọi hàm này khi cần (màn hình đơn, job định kỳ cho các đơn chưa xuất hoá đơn); package không theo dõi.

**Huỷ đơn.** `cancelOrder(id, { voidPayments })` (mặc định `false`, như KiotViet):

1. Gọi `getOrderInvoicing(id)`. Đơn đã có hoá đơn chưa huỷ → `kind: 'conflict'` kèm hoá đơn (`existing`), **không** gửi `DELETE`. Kế toán xử lý hoá đơn (và HĐĐT) trên KiotViet trước.
2. Đơn đã huỷ → trả về thành công, không gọi lại (huỷ hai lần là vô hại).
3. Gửi `DELETE`. `uncertain` → app gọi `getOrder` để kiểm tra.

### 7.5 Khách hàng và thông tin xuất HĐĐT

```ts
type CustomerInput = {
  code?: string;                     // app có thể đặt mã riêng (POST /customers nhận code)
  name: string;
  phone?: string;                    // lưu dạng 0xxxxxxxxx; findCustomers chuẩn hoá cả hai phía
  email?: string; address?: string; locationName?: string; wardName?: string;
  gender?: 'male' | 'female'; birthDate?: string;   // 'YYYY-MM-DD'
  note?: string; groupIds?: number[]; branchId?: number;
  einvoice?: {
    buyerType: 'individual' | 'organization';       // KiotViet type 0 | 1
    organization?: string;           // bắt buộc khi organization
    taxCode?: string;                // bắt buộc khi organization, ≤ 50 ký tự
    address?: string;                // addressEInvoice, bắt buộc khi organization
    buyerName?: string; email?: string; phone?: string;
    idNumber?: string;               // passportNumber / CCCD
    budgetCode?: string; bankName?: string; bankAccount?: string;
    administrativeAreaId?: number;
  };
};
```

- Kiểm tra trước khi gửi các trường bắt buộc theo `buyerType`.
- `findCustomers({ phone })` chuẩn hoá SĐT (`0…`/`84…`/`+84…`) giống `toPhoneE164` của pancake, gọi API với dạng `0xxxxxxxxx`, và lọc lại phía client theo SĐT chuẩn hoá. Trả mảng (có thể nhiều khách cùng SĐT).
- `PUT /customers/{id}` theo tài liệu **không có** trường HĐĐT. Nếu §8 xác nhận đúng vậy, `updateCustomer` với `einvoice` ném `kind: 'unsupported'` và README hướng dẫn cập nhật trên KiotViet.

### 7.6 Kiểu dữ liệu danh mục (đã chuẩn hoá)

```ts
type KiotVietProduct = {
  retailer: string;
  id: number; code: string; barcode: string | null;
  name: string; fullName: string;           // fullName gồm thuộc tính + đơn vị
  categoryId: number | null; categoryName: string | null;
  unit: string | null;
  masterProductId: number | null;           // cùng loại hàng (biến thể)
  masterUnitId: number | null;              // null = đơn vị cơ bản
  conversionValue: number;                  // 1 = đơn vị cơ bản
  attributes: { name: string; value: string }[];
  hasVariants: boolean; allowsSale: boolean; isActive: boolean | null;
  productType: 'normal' | 'combo' | 'service' | 'unknown';
  basePrice: number;                        // đồng
  taxRate: number | null;
  weight: number | null;
  inventories: { branchId: number; onHand: number; reserved: number; cost: number | null }[];
  createdAt: Date | null; modifiedAt: Date | null;
  isRemoved: boolean;
  raw: unknown;
};
type KiotVietBranch = { retailer; id; code: string | null; name; address; phone; isRemoved; modifiedAt; raw };
type KiotVietUser = { retailer; id; userName; name; phone; isRemoved; raw };
type KiotVietSaleChannel = { retailer; id; name; isActive; raw };
type KiotVietBankAccount = { retailer; id; bankName; accountNumber; description; isRemoved; modifiedAt; raw };
```

- Mỗi đơn vị tính / biến thể là **một bản ghi sản phẩm riêng** có id/mã riêng, nối bằng `masterUnitId`/`masterProductId` (suy ra từ tài liệu, xác minh ở §8). App ghép theo `code`/`barcode` của đúng đơn vị bán.
- Hàm chuẩn hoá export riêng, không ném lỗi với trường lạ/thiếu; chỉ ném `KiotVietPayloadError` khi thiếu `id` (sản phẩm: thiếu `id` hoặc `code`).

### 7.7 Interface lưu trữ

```ts
type Resource = 'products' | 'branches' | 'users' | 'saleChannels' | 'bankAccounts';
interface KiotVietStore {
  upsert(resource: Resource, rows: KiotVietRecord[]): Promise<UpsertResult>;   // sản phẩm: kèm thay toàn bộ tồn theo chi nhánh
  markRemoved(resource: Resource, retailer: string, ids: number[], at: Date): Promise<number>;
  getSyncState(retailer: string, resource: Resource): Promise<SyncState | null>;
  setSyncState(state: SyncState): Promise<void>;
  withLock<T>(retailer: string, resource: Resource, fn: () => Promise<T>): Promise<T | null>;
}
type UpsertResult = { inserted: number; updated: number; skippedStale: number };
type SyncState = { retailer; resource; cursorAt: Date | null; lastRunAt; lastSuccessAt; lastError: string | null };
```

- **Chống ghi đè bằng bản cũ**: có `modifiedAt` → chỉ ghi khi mới ≥ cũ. Không có → so hash nội dung (bỏ các trường tồn kho biến động khỏi hash của sản phẩm, vì tồn được ghi riêng), "bản đến sau thắng".
- Bản ghi đã `isRemoved` được ghi lại thành còn nếu sau đó KiotViet trả lại nó (khôi phục).
- `createMemoryStore()` cho test.

### 7.8 Bản Postgres (`@hl/kiotviet/postgres`)

- Export danh sách migration đánh số `kiotvietMigrations` (`{ id, up, down }`, bắt đầu `0001_initial`) và `kiotvietMigration(id)`; app chạy từng bản trong migration của nó, mỗi file migration của app trỏ một id. Bản đã phát hành không sửa (test chốt hash); đổi schema bằng bản đánh số tiếp theo.

| Bảng | Khoá | Cột chính |
|---|---|---|
| `kiotviet_products` | `(retailer, id)` | `code`, `barcode`, `name`, `full_name`, `category_id`, `category_name`, `unit`, `master_product_id`, `master_unit_id`, `conversion_value numeric`, `attributes jsonb`, `has_variants`, `allows_sale`, `is_active`, `product_type`, `base_price bigint`, `tax_rate numeric`, `weight numeric`, `created_at`, `modified_at`, `is_removed`, `removed_at`, `content_hash`, `raw jsonb`, `synced_at` |
| `kiotviet_product_inventories` | `(retailer, product_id, branch_id)` | `on_hand numeric`, `reserved numeric`, `cost bigint`, `synced_at` |
| `kiotviet_branches` | `(retailer, id)` | `code`, `name`, `address`, `phone`, `modified_at`, `is_removed`, `raw`, `synced_at` |
| `kiotviet_users` | `(retailer, id)` | `user_name`, `name`, `phone`, `is_removed`, `raw`, `synced_at` |
| `kiotviet_sale_channels` | `(retailer, id)` | `name`, `is_active`, `raw`, `synced_at` |
| `kiotviet_bank_accounts` | `(retailer, id)` | `bank_name`, `account_number`, `description`, `modified_at`, `is_removed`, `raw`, `synced_at` |
| `kiotviet_sync_state` | `(retailer, resource)` | `cursor_at`, `last_run_at`, `last_success_at`, `last_error` |

- Chỉ mục để app ghép: `kiotviet_products (retailer, code)` (unique trong các bản chưa xoá — nếu KiotViet cho trùng mã sau xoá thì bỏ unique, xem §8), `kiotviet_products (retailer, barcode)`, `kiotviet_products (retailer, master_product_id)`, `kiotviet_products (retailer, modified_at)`.
- `kiotviet_product_inventories` → `kiotviet_products` có khoá ngoại `ON DELETE CASCADE`; upsert sản phẩm và thay tồn của nó trong một transaction, chỉ khi sản phẩm thực sự được ghi.
- `withLock` bằng `pg_try_advisory_lock` như pancake. Bỏ `\u0000` khỏi chuỗi trước khi ghi. Không có dữ liệu cá nhân trong các bảng này ngoài tên/SĐT nhân viên (`kiotviet_users`) — không cần RLS.

### 7.9 Đồng bộ (backfill và đối soát dùng chung)

```ts
syncRetailer({
  client, store,
  resources?: Resource[],      // mặc định tất cả
  overlapMs?: number,          // mặc định 10 phút
  fullScanEvery?: number,      // sản phẩm: cứ N lượt thì quét toàn bộ một lần, mặc định 96 (~1 ngày nếu 15 phút/lượt)
  now?, signal?,
}) → Promise<SyncReport>      // theo resource: fetched, inserted, updated, skippedStale, removed, failed, failures, from, to, durationMs, skippedLocked?
```

Mỗi resource chạy tuần tự trong `store.withLock`, giống pancake §7.6:

1. `runStartedAt = now()`; đọc `SyncState`.
2. Chưa có cursor → **backfill**: kéo hết, `orderBy=modifiedDate`, `orderDirection=Asc`, `pageSize=100`. Có cursor → **đối soát**: `lastModifiedFrom = cursorAt − overlapMs`, `includeRemoveIds=true`.
3. Mỗi trang: chuẩn hoá → upsert một lô; `removedIds` → `markRemoved`. Lỗi chuẩn hoá từng bản ghi → `failed`, không dừng. Lỗi API sau khi hết lượt thử → dừng resource, ghi `lastError`, **không dời cursor**.
4. Xong → `cursorAt = runStartedAt`.

- Sản phẩm gửi `includeInventory=true`. Chi nhánh/nhân viên/kênh bán/tài khoản ngân hàng ít bản ghi → mỗi lượt kéo toàn bộ (không cursor), và đánh dấu xoá những bản không còn xuất hiện *(quyết định của tôi — rẻ và tự sửa lệch)*. Kênh bán không có trường đánh dấu xoá nên chỉ cách này dùng được.
- **Quét toàn bộ sản phẩm định kỳ** (`fullScanEvery`): bắt các trường hợp `lastModifiedFrom` hoặc `removeId` không đáng tin (§8) — sản phẩm không còn xuất hiện trong lượt quét toàn bộ được đánh dấu `is_removed`. Chỉ đánh dấu khi lượt quét toàn bộ đi hết các trang không lỗi và số bản ghi kéo được khớp `total`.
- **Tồn kho** chỉ đổi khi `modifiedDate` của sản phẩm đổi (§8: bán hàng có làm đổi `modifiedDate` không). Nếu không đổi, tồn trong bảng có thể cũ; README ghi rõ tồn trong bảng chỉ để tham khảo, còn KiotViet tự kiểm tra tồn khi tạo hoá đơn.
- Ước lượng hạn mức: 5000 sản phẩm = 50 GET/lượt quét toàn bộ; đối soát 15 phút thường 1–3 GET/resource. Nằm xa dưới 3000/giờ.

**Việc của app** (README có ví dụ): worker gọi `syncRetailer` mỗi 15 phút; script backfill chạy tay lần đầu; bảng ghép `product_id` của app ↔ `kiotviet_products.id`, ghép tự động theo `code`/`barcode` và màn hình cho người ghép tay phần còn lại; trước khi đẩy đơn, kiểm tra mọi dòng đã ghép và sản phẩm KiotViet chưa `is_removed`, `allows_sale`.

### 7.10 Lỗi

`KiotVietError` có `kind`, `httpStatus`, `endpoint` (không có token/secret), `message` (thông điệp của KiotViet nếu đọc được), `raw` (cắt ngắn), và với `conflict` thêm `existing`.

| `kind` | Khi nào |
|---|---|
| `'auth'` | lấy token thất bại, hoặc `401` sau khi đã làm mới token |
| `'forbidden'` | `403` |
| `'not_found'` | `404` |
| `'bad_request'` | `400`/`422` — gồm các lỗi do thiết lập cửa hàng (hết tồn, chưa bật đặt hàng); thông điệp KiotViet giữ nguyên trong `message` |
| `'rate_limited'` | `429` khi đã hết lượt thử lại |
| `'server'` | `5xx` của GET khi đã hết lượt thử lại |
| `'network'` | lỗi mạng/timeout của GET khi đã hết lượt thử lại |
| `'uncertain'` | timeout, lỗi mạng hoặc `5xx` của **ghi** — có thể đã được xử lý |
| `'conflict'` | huỷ đơn đã có hoá đơn (§7.4) |
| `'validation'` | input sai, phát hiện trước khi gọi API |
| `'unsupported'` | việc API không làm được (§7.5) |
| `'payload'` | response sai cấu trúc |
| `'config'` | cấu hình client sai |

- Coi là lỗi khi HTTP không 2xx. Định dạng body lỗi chưa biết (§8); bộ phân loại đọc `message`/`Message`/`responseStatus.message` nếu có, và được cập nhật theo kết quả §8.

## 8. Bước đầu tiên: xác minh với cửa hàng thật

Tài liệu thiếu nhiều chỗ. Kế hoạch **bắt đầu bằng script thu thập** (như pancake §8): người dùng tự chạy với `client_id`/`client_secret` thật **của cửa hàng thử**; script xoá thông tin cá nhân trước khi ghi `test/fixtures/`; mọi phát hiện ghi vào `docs/dev-findings.md`.

**Chốt an toàn của script và test ghi** (người dùng chốt: trên cửa hàng thử chỉ tạo đơn, không xuất hoá đơn):

- Script không có đường code nào gọi `POST /invoices`, `DELETE /invoices`, `POST /payments`, hay gửi `makeInvoice`. Test đơn vị kiểm tra điều này (transport giả ghi lại mọi request).
- Phần ghi chỉ chạy khi `KIOTVIET_ALLOW_WRITES=1` **và** `KIOTVIET_CONFIRM_RETAILER` trùng đúng với `KIOTVIET_RETAILER` — tránh chạy nhầm sang cửa hàng thật.
- Đơn thử dùng một khách giả do script tạo (mã `HLTEST-…`), `reference` có tiền tố `HLTEST-`, và **huỷ ngay** sau khi đọc lại. Cuối script liệt kê các đơn `HLTEST-` chưa huỷ (nếu lần chạy trước dừng giữa chừng) và huỷ chúng.
- Chạy các bước chỉ đọc trước; dừng nếu `GET /settings` cho thấy chưa bật đặt hàng.

Những điểm phải xác minh (chặn việc coi package là xong):

1. **Định dạng lỗi** (body, HTTP status) của: thiếu trường, sai `productId`, hết tồn, chưa bật đặt hàng, token sai/hết hạn, vượt hạn mức (có header `Retry-After`/hạn mức còn lại không).
2. **Trường bắt buộc tối thiểu** của `POST /orders`; có nhận `customer: { id }` hay cần `customer.code`.
3. Nghĩa của `discount` / `discountRatio` ở dòng (theo đơn vị hay cả dòng) và ở đơn; cách KiotViet tính thuế khi không gửi `OrderDetailTaxs` (lấy theo thuế của sản phẩm?); `total` trả về là trước hay sau thuế.
4. **Mã trạng thái đơn** (`status`/`statusValue`) qua các bước có thể thấy được trên cửa hàng thử: vừa tạo, đã huỷ. Các trạng thái khác (đang giao, hoàn thành) lấy từ đơn cũ trên cửa hàng thử nếu có (chỉ đọc).
5. **Hoá đơn (chỉ đọc)**: `GET /invoices?orderId=` trả gì cho đơn chưa có hoá đơn; nếu cửa hàng thử có sẵn hoá đơn cũ gắn đơn đặt hàng thì đọc để lấy hình dạng dữ liệu và mã trạng thái. Không tạo hoá đơn mới. Nếu không có mẫu nào, chuẩn hoá theo tài liệu và để `stage: 'unknown'` cho mã lạ.
6. Múi giờ của `purchaseDate`, `modifiedDate` và định dạng `lastModifiedFrom` (không có hậu tố múi giờ → giả định giờ Việt Nam, UTC+7).
7. `lastModifiedFrom` + `includeRemoveIds` của `/products`: id bị xoá có trả về không, trong khoảng thời gian nào; đặt hàng/đổi tồn có làm đổi `modifiedDate` không; mã sản phẩm có được dùng lại sau khi xoá không.
8. Đơn vị tính và biến thể có đúng là bản ghi sản phẩm riêng không.
9. `DELETE /orders/{id}` trả gì với đơn đã huỷ; đơn huỷ còn trả về ở `GET /orders` không.
10. `PUT /customers/{id}` có nhận trường HĐĐT không.
11. `GET /customers?contactNumber=` so khớp chính xác hay một phần, nhận dạng `0…` hay `84…`.
12. `description` của đơn có giới hạn độ dài không; có bị KiotViet sửa không.

**Ngoài script, không chặn package:** sau khi tích hợp, kế toán chuyển một đơn thật thành hoá đơn trên KiotViet; khi đó kiểm tra `getOrderInvoicing` trả đúng, và HĐĐT có lấy đủ thông tin người mua từ hồ sơ khách không.

## 9. Để lại cho người triển khai

- Cấu trúc file trong `src/`, tên lớp lỗi con, tổ chức hàm chuẩn hoá — theo mẫu `@hl/pancake`/`@hl/viettelpost`.
- Tên cột cụ thể, kiểu số cho cột không phải tiền.
- Tách trang tài liệu KiotViet thành `docs/kiotviet-api/` (chỉ các mục package dùng, cộng mục lục).
- Test:
  - đơn vị: token (single-flight, làm mới, 401), thử lại GET, không thử lại ghi, `uncertain`, hạn mức, chuẩn hoá, phân trang và `removedIds`, so tổng tiền đơn, `cancelOrder` chặn đơn đã có hoá đơn, không request nào tới endpoint hoá đơn/thanh toán ghi, quy tắc chống ghi đè (memory store);
  - tích hợp Postgres: chỉ chạy khi có `KIOTVIET_TEST_DATABASE_URL`;
  - API thật: chỉ chạy khi có `KIOTVIET_CLIENT_ID`…; phần ghi theo chốt an toàn ở §8.
- README tiếng Việt: lấy client_id/secret (Thiết lập cửa hàng → Thiết lập kết nối API), các thiết lập KiotViet cần bật (Cho phép đặt hàng; đặt/bán khi hết tồn nếu kho không quản lý trên KiotViet; HĐĐT), quy tắc `uncertain`, khoá chống bấm đôi phía app, worker 15 phút, ví dụ bảng ghép sản phẩm, cách kế toán chuyển đơn thành hoá đơn trên KiotViet và cách app đọc lại bằng `getOrderInvoicing`.

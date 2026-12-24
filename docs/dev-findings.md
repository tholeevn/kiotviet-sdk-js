# Phát hiện từ cửa hàng thử (dev findings)

Nguồn: `scripts/capture-fixtures.ts`, hai lần chạy trên cửa hàng thử ngày 2026-12-15 (lần 2 sau khi cửa hàng được bật `AllowOrderWhenOutStock` và có tồn cho một sản phẩm). Fixture ở `test/fixtures/` đã qua `redact`; ở đây chỉ trích tên trường, cấu trúc, mã HTTP.

Quy ước: "đã xác minh" nghĩa là có fixture chứng minh. "Chưa xác minh" kèm giả định mà code sẽ dùng.

## Tóm tắt

- Lần 2 tạo được khách và đơn: `customer-create-branch-number.json`, `customer-create-org-branch-number.json`, `order-create-*.json` (5 đơn: min, customer-code, discount, delivery, longdesc), `order-N-detail/-invoices/-delete` cho N = 1, 4, 5, 7, 8, `order-delete-again.json`, `order-after-delete.json`.
- Chưa xác minh được: thuế trên đơn (`order-create-tax.json` vẫn `skipped` vì script đọc `taxId` mà endpoint `/tax` trả `id`; đã sửa script), mã trạng thái đơn ngoài 1 và 4, mã trạng thái hoá đơn ngoài 1, hoá đơn gắn với đơn đặt hàng (mọi hoá đơn mẫu có `orderCode` rỗng), đơn vị/biến thể (không có `masterUnitId`/`masterProductId` ở các sản phẩm đã lấy mẫu), vượt hạn mức 429.
- Điểm khác tài liệu: lỗi nghiệp vụ là HTTP 420; `branchId` của khách là số, không phải mảng; thuế ở `/tax` (không phải `/tax/detail`), trường là `id`/`name`/`typeName`; id sản phẩm bị xoá là `removedIds`; tạo khách trả `{ message, data }` còn tạo đơn trả đối tượng trực tiếp.

## 12 câu hỏi của §8

### 1. Định dạng lỗi
Bằng chứng: `customer-create.json`, `order-error-no-branch.json`, `order-error-bad-product.json`, `bad-token.json`, `token-error.json`, `taxes.json`, `taxes-alt-taxes.json`.
- Lỗi nghiệp vụ: **HTTP 420**, body `{ "responseStatus": { "errorCode", "message", "errors": [] } }`. `errorCode` đã thấy: `KvValidateException` (khách thiếu chi nhánh), `KvValidateBranchException` (đơn thiếu `branchId`: "Chi nhánh không tồn tại"), `KvValidateOrderException` (sai `productId`: "Hàng hóa: 1 không hợp lệ"). Ở lần chạy 1, khi hết tồn và chưa bật đặt hàng khi hết tồn, đơn bị từ chối bằng `KvValidateOrderException` với message "Đặt hàng quá số lượng cho phép" (xem lịch sử git của fixture; file hiện tại là lần 2).
- Token sai khi gọi API: **401**, body chuỗi thuần ("Unauthorized"), có header `www-authenticate`.
- Lấy token với secret sai: **400**, `{ "error": "invalid_client" }`.
- Đường dẫn không tồn tại: **404**, body là số `404`.
- Vượt hạn mức: chưa xác minh (không chạm). Response 200 có header `ratelimit`, `remaining`, `reset`, `hits`; không có `retry-after` trên 200. Giả định 429 mang `Retry-After` như Task 2.

### 2. Trường tối thiểu của `POST /orders`; `customer: { id }` hay `{ code }`
Bằng chứng: `order-create-min.json`, `order-create-customer-code.json`, `order-error-no-branch.json`.
- Body tối thiểu đã thành công (HTTP 200): `branchId`, `makeInvoice: false`, `customer: { id }`, `orderDetails: [{ productId, productCode, quantity, price }]`, `description`. Không gửi `purchaseDate`: server đặt giờ hiện tại.
- 24/12/2026, cửa hàng thật: body có `purchaseDate` bị từ chối "Thiết lập “Không cho phép thay đổi thời gian bán hàng” đang không được bật" (khớp docs/kiotviet-api/orders.md). SDK chỉ gửi `purchaseDate` khi người gọi đặt.
- 24/12/2026, cửa hàng thật (đơn DH261220PK0023): `orderDetails[].discount` trừ **trên từng đơn vị** — gửi 4 × 280.091, discount 2 thì thành tiền dòng 1.120.356 (= 4 × 280.089), không phải 1.120.362. SDK cho đơn giá lẻ tối đa 2 chữ số để người gọi khỏi dùng discount bù làm tròn; KiotViet làm tròn thành tiền thế nào thì chưa đo.
- Thiếu `branchId`: 420 `KvValidateBranchException`.
- **`customer: { id }` và `customer: { code }` đều được**, cùng ra `customerId` và `customerCode`.
- Đơn không có `customer`: chưa xác minh.
- Response tạo đơn là **đối tượng đơn trực tiếp** (không bọc `data`); `orderDetails` là **mảng**.

### 3. `discount`, `discountRatio`, thuế, `total`
Bằng chứng: `order-create-discount.json`, `order-5-detail.json`, `order-create-delivery.json`, `order-create-tax.json` (`skipped`).
- Gửi dòng `discount: 1000` (giá 1000, số lượng 1) và đơn `discount: 2000`: dòng trả `discount: 1000`, `viewDiscount: 1000`, `subTotal: 0`; đơn trả `discount: 2000`, `total: -2000`. Vậy `discount` ở dòng là **số tiền (đồng) trừ vào thành tiền dòng**; `discount` ở đơn trừ tiếp vào tổng `subTotal`; **không bị chặn âm** (`total` có thể âm).
- `discount` dòng theo đơn vị hay cả dòng: chưa xác minh (số lượng đều là 1). Giả định: cả dòng.
- `discountRatio` (%): không thử, chưa xác minh.
- `total` = Σ`subTotal` − `discount` đơn; **không cộng phí giao hàng** (đơn có `orderDelivery.price: 30000` vẫn `total: 1000`, `order-create-delivery.json`).
- Thuế: chưa xác minh. Khi không gửi `OrderDetailTaxs`, dòng trả `orderDetailTaxs: []` và `total` bằng tổng thành tiền, nghĩa là KiotViet không tự cộng thuế (`ProductVATType: 0` ở `settings.json`).
- Ở danh sách (`orders-since.json`) `orderDetails[].subTotal` luôn là 0, khác `order-N-detail.json` (đúng). **Không dùng `subTotal` ở danh sách.**

### 4. Mã trạng thái đơn
Bằng chứng: `order-create-min.json`, `order-1-detail.json`, `orders-since.json`, `order-after-delete.json`.
- Đơn mới tạo: `status: 1`, `statusValue: "Phiếu tạm"`.
- Sau `DELETE`: `status: 4`, `statusValue: "Đã hủy"` (chú ý "hủy"), có thêm `modifiedDate`.
- Các trạng thái khác: chưa xác minh (không có đơn nào khác; `orders-page.json` `total: 0`).

### 5. Hoá đơn (chỉ đọc)
Bằng chứng: `invoices-page.json` (5 mẫu, `total: 46`), `order-N-invoices.json`.
- `GET /invoices?orderId=<id>` cho đơn chưa có hoá đơn: **200**, `{ total: 0, pageSize: 20, data: [], timestamp }` (`order-1-invoices.json`...).
- Hoá đơn: `id, code, purchaseDate, branchId, branchName, soldById, soldByName, customerId, customerCode, customerName, orderCode, total, totalPayment, status, statusValue, usingCod, createdDate, invoiceDetails[]`. Cả 5 mẫu: `status: 1`, "Hoàn thành", `orderCode` rỗng. **Không có trường `orderId`** trong response.
- Hoá đơn gắn đơn: chưa xác minh (không có mẫu). Chuẩn hoá theo tài liệu, mã lạ → `unknown`.

### 6. Múi giờ
Bằng chứng: `customer-create-branch-number.json`, `customer-update-einvoice.json`, `orders-since.json`.
- Chuỗi thời gian thường không hậu tố, 7 chữ số thập phân. Riêng `data.createdDate` của response tạo khách có hậu tố `+07:00`, và cùng bản ghi đọc lại bằng GET là chuỗi không hậu tố cùng giờ đồng hồ: **không hậu tố = UTC+7**. `timestamp` của mọi response cũng có `+07:00`.
- `lastModifiedFrom=2026-12-15T10:43:23` (giờ UTC+7, không hậu tố) trả về 5 đơn tạo lúc 10:48 (`orders-since.json`): server hiểu chuỗi là UTC+7.
- Giữ `parseKvTime`/`formatKvTime`.

### 7. `lastModifiedFrom` + `includeRemoveIds` của `/products`
Bằng chứng: `products-modified.json`, `products-recent.json`, `products-page.json`.
- Có khoá **`removedIds`** (mảng, rỗng) ngang hàng `total`, `pageSize`, `data`. Tài liệu viết `removeId`.
- Id bị xoá trả về trong khoảng nào, đặt hàng/đổi tồn có đổi `modifiedDate` không, mã sản phẩm dùng lại: chưa xác minh (chưa xoá sản phẩm nào).
- Sản phẩm chưa sửa **không có `modifiedDate`** (chỉ `createdDate`). Với `lastModifiedFrom` 7 ngày trước, `total` vẫn 30. Giả định: thiếu `modifiedDate` thì dùng `createdDate`.
- `orderBy=modifiedDate&orderDirection=Desc`: 200, nhưng id trả về tăng dần và không sản phẩm nào có `modifiedDate`, nên **chưa chứng minh được sắp xếp**. Code không dựa vào thứ tự.
- `pageSize=100`: 200, `count` 30, `total` 30, khoảng 100 ms (`products-pagesize-100.json`).

### 8. Đơn vị tính và biến thể
Bằng chứng: `product-detail.json`, `products-page.json`, `products-modified.json`. Các sản phẩm đã lấy mẫu không có `masterUnitId`/`masterProductId`, `hasVariants: false`, `conversionValue: 1`. Chưa xác minh đơn vị/biến thể có phải bản ghi riêng không; giả định theo tài liệu: bản ghi riêng nối bằng `masterUnitId`/`masterProductId`. Dòng đơn trả `isMaster: true`.
`GET /products/{id}` trả đối tượng trực tiếp, đã kèm `inventories[]`.

### 9. `DELETE /orders/{id}` và đơn đã huỷ
Bằng chứng: `order-1-delete.json`, `order-delete-again.json`, `order-after-delete.json`, `order-{4,5,7,8}-delete.json`.
- `DELETE /orders/{id}?IsVoidPayment=false` → **200** `{ "message": "Xóa dữ liệu thành công" }`; thực chất là **huỷ**.
- `DELETE` lần hai trên đơn đã huỷ → **200**, cùng message (idempotent).
- `GET /orders/{id}` sau khi huỷ → **200**, `status: 4`, `statusValue: "Đã hủy"` (không phải 404).
- Đơn đã huỷ còn trả ở `GET /orders` không: chưa xác minh (`orders-since` chụp trước khi huỷ). Giả định có.

### 10. `PUT /customers/{id}` và trường HĐĐT
Bằng chứng: `customer-update-einvoice.json`, `customer-create-org-branch-number.json`. PUT với `emailEInvoice` → 200, response `{ message, data }` có `data.emailEInvoice`; `GET /customers/{id}` đọc lại cũng có. **Nhận và lưu `emailEInvoice`.** Các trường HĐĐT khác trên PUT chưa thử. Khi tạo khách tổ chức, `type`, `organization`, `taxCode`, `addressEInvoice` đều được lưu. Body PUT gồm `code`, `name`, `contactNumber` được chấp nhận.

### 11. `GET /customers?contactNumber=`
Bằng chứng: `customers-by-phone-full.json` (1 kết quả), `customers-by-phone-partial.json` (0), `customers-by-phone-84.json` (0). **Khớp chính xác, chỉ dạng `0…`**: 6 số cuối và dạng `84…` không khớp. Lưu ý: `_query` của file `-84` hiện số `0…` vì `redact` gộp hai dạng thành một số giả; kết quả 0 vẫn đúng. Khách có sẵn không có `contactNumber` ở response (trường rỗng bị bỏ).

### 12. Độ dài và việc sửa `description`
Bằng chứng: `order-create-longdesc.json`, `order-8-detail.json`. Mô tả 300 ký tự được nhận và trả lại nguyên 300 ký tự (không cắt, không sửa). Giới hạn trên 300: chưa xác minh. Mô tả `[HL:…] thu` cũng trả lại nguyên văn (`order-1-detail.json`).

## Ảnh hưởng tới code

### Định dạng lỗi và `extractMessage`
- `extractMessage` đọc `responseStatus.message` (đúng với 420). Body chuỗi hoặc số rơi về `HTTP <status>`.
- `classifyHttpError(420)` → `bad_request` (đã làm). `responseStatus.errorCode` nằm trong `raw`; code có thể phân biệt `KvValidateOrderException` / `KvValidateBranchException` khi cần.
- 401 body chuỗi → `auth`; token 400 `invalid_client` → `auth`; 404 body số → `not_found`.

### Múi giờ
Không đổi `src/time.ts`. Chuỗi không hậu tố = UTC+7 (có chứng cứ); phần thập phân 7 chữ số vẫn đọc được. Bản ghi thiếu `modifiedDate` dùng `createdDate`.

### Bảng trạng thái đơn → `OrderStage`
Khớp `ORDER_STAGES` trong `src/normalize/sales.ts`. Chỉ hai mã đã xác minh; mã lạ → `unknown` (không đoán số).
| `status` | `statusValue` | `OrderStage` | Chứng cứ |
|---|---|---|---|
| 1 | Phiếu tạm | `draft` | đã xác minh (`order-create-min.json`) |
| 4 | Đã hủy | `cancelled` | đã xác minh (`order-after-delete.json`) |
| 2 | Đang giao hàng | `delivering` | theo tài liệu, chưa xác minh |
| 3 | Hoàn thành | `completed` | theo tài liệu, chưa xác minh |
| 5 | Đã xác nhận | `confirmed` | theo tài liệu, chưa xác minh |
| khác | khác | `unknown` | |

`cancelOrder` chỉ `DELETE` khi stage là `draft` hoặc `confirmed`.

Bảng giả định ở bản nháp trước (4 = hoàn thành, 5 = huỷ) là **sai**: 4 là huỷ.

### Bảng trạng thái hoá đơn → `InvoiceStage`
Chỉ `status: 1` + "Hoàn thành" → `completed` đã xác minh (`invoices-page.json`). Các mã khác chưa xác minh: giữ bảng theo tài liệu, chuẩn hoá theo `statusValue` ("Đã hủy" → `cancelled`, "Đang xử lý" → `processing`), mã lạ → `unknown`.

### `customer: { id }` hay `{ code }`
Cả hai chạy. Gửi `{ id }` khi có id, nếu không thì `{ code }`.

### Nghĩa `discount` ở dòng và `total`
`discount` ở dòng và đơn là số tiền (đồng). `total` = Σ`subTotal` − `discount` đơn, không gồm phí giao hàng, có thể âm. Code chỉ gửi `discount` khi người dùng đưa vào, chặn giá trị âm phía client, và đọc `total` từ response (không tự tính). Không dùng `subTotal` ở danh sách. Chưa xác minh `discount` dòng khi số lượng > 1.

### `OrderDetailTaxs`
Không gửi (không cần; dòng trả `orderDetailTaxs: []`). Chưa xác minh hành vi khi gửi.

### COD
`usingCod` (boolean) có ở đơn và hoá đơn; đơn có `orderDelivery` thì `usingCod: true` (`order-create-delivery.json`). Không có trường số tiền COD. **Bỏ `delivery.codAmount` khỏi `CreateOrderInput`**; đọc `usingCod` và phí giao ở `orderDelivery.price`.

### `PUT /customers` và HĐĐT
Nhận `emailEInvoice` (đã xác minh). Code đọc lại sau khi ghi để xác nhận các trường HĐĐT khác (chưa xác minh từng trường).

### `contactNumber`
Khớp chính xác, chỉ dạng `0…`. Code gửi `0xxxxxxxxx`, không tìm theo 6 số cuối hay `84…`.

### Độ dài `description`
300 ký tự được giữ nguyên. Code giữ `[HL:<ref>] <ghi chú>` và giới hạn phía client ở mức an toàn (chưa thử trên 300).

### `orderBy=modifiedDate`
Được chấp nhận nhưng không chứng minh được thứ tự; code không phụ thuộc thứ tự.

### `removeId`
Khoá thật là `removedIds`. Normalizer chấp nhận `removeId`/`removeIds`/`removedIds`.

### Đơn đã xoá
`DELETE` là huỷ (200), lặp lại cũng 200; `GET` sau đó 200 với `status: 4`. `cancelOrder` coi lần hai là thành công và xác nhận bằng `GET`.

### Bao bì response
- Danh sách: `{ total, pageSize, data: [...], timestamp }`; `/products` với `includeRemoveIds` thêm `removedIds`.
- Chi tiết `GET /orders/{id}`, `/customers/{id}`, `/products/{id}`: đối tượng trực tiếp.
- Tạo **đơn**: đối tượng trực tiếp. Tạo/sửa **khách**: `{ message: "Cập nhật dữ liệu thành công", data: {…} }` (đọc `data`). Code đọc `id` ở gốc hoặc trong `data`.
- `orderDetails` là mảng; request dùng `OrderDetailTaxs`, response dùng `orderDetailTaxs`.
- `GET /settings`: đối tượng phẳng PascalCase, không có `data`.

### `branchId` của khách
Tài liệu ghi `int[]` nhưng **số đơn thuần mới được** (`customer-create-branch-number.json`); mảng bị từ chối 420 "Bạn chưa nhập chi nhánh" (`customer-create.json`). Code gửi `branchId` là số.

### Đường dẫn thuế
`GET /tax` → 200 (`taxes-alt-tax.json`): `{ total, pageSize, data: [{ id, name, value?, type, typeName }] }` (`value` vắng ở KCT/KKKNT). `GET /tax/detail` (theo tài liệu) và `GET /taxes` → 404. Dùng `/tax`, trường là `id` (không phải `taxId`).

### Token
Lỗi token: 400 `{ "error": "invalid_client" }` → `auth`. Token sai khi gọi API: 401, body chuỗi → `auth`.

### Khác biệt so với tài liệu (tên, chữ hoa/thường)
- `removedIds` (tài liệu `removeId`).
- Thuế: `/tax` với `id` (tài liệu `/tax/detail` với `taxId`).
- `OrderDetailTaxs` ở request, `orderDetailTaxs` ở response.
- `branchId` của khách là số (tài liệu mảng).
- Response đơn có `SaleChannelId`, `PriceBookId`, `SaleChannelName`, `SaleChannel` (PascalCase); `settings` PascalCase.

## Tạo hoá đơn (`POST /invoices`) — chưa thử trên cửa hàng thật (24/12/2026)
Body theo tài liệu 2.12.3: `branchId`, `customerId`, `soldById`, `saleChannelId`, `invoiceDetails[] { productId | productCode, quantity, price }`, `discount`, `totalPayment`, `method: 'Transfer'`, `accountId`, `usingCod: false`, `description`. Tài liệu không liệt kê `description` ở request (response có): nếu KiotViet không lưu, `findInvoiceByReference` không tìm lại được hoá đơn sau lỗi `uncertain`. Cần xác minh khi đẩy hoá đơn đầu tiên: hoá đơn tạo được, `description` lưu, phiếu thu CK đúng tài khoản, `total` khớp.

## Việc còn lại
1. Chạy lại để có `order-create-tax.json` (script đã đọc `id`).
2. Tìm mẫu trạng thái đơn khác (xác nhận, đang giao, hoàn thành) và hoá đơn gắn đơn nếu cần chuẩn hoá thêm.
3. Thử `discount` dòng với số lượng > 1 và `discountRatio`.

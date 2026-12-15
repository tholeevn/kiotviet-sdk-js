# Phát hiện từ cửa hàng thử (dev findings)

Nguồn: `scripts/capture-fixtures.ts`, chạy chỉ đọc rồi chạy ghi trên cửa hàng thử (ngày 2026-12-15). Fixture ở `test/fixtures/` đã qua `redact`. Chỉ trích tên trường, cấu trúc, mã HTTP.

## Tóm tắt quan trọng

- **Phần ghi gần như không thu được dữ liệu.** `POST /customers` bị từ chối vì thiếu chi nhánh; mọi `POST /orders` hợp lệ bị từ chối vì "đặt hàng quá số lượng cho phép" (cửa hàng thử có `AllowOrderWhenOutStock: false`; trong các sản phẩm đã lấy mẫu trong fixture (3 mục ở `products-page`/`products-modified` và `product-detail`) `onHand` là 0 và `basePrice` là 0; toàn bộ 30 sản phẩm: chưa xác minh bằng fixture, vì `products-pagesize-100.json` chỉ lưu `count`/`total`/`ms`). Hệ quả: không có đơn nào được tạo, nên không có `order-N-detail`, `order-N-invoices`, `order-N-delete`, `order-delete-again`, `order-after-delete`. Nhiều câu trả lời dưới đây là "chưa xác minh".
- Cửa hàng thử **không có đơn đặt hàng nào** (`orders-page`: `total: 0`), nên chưa thấy mã trạng thái đơn.
- Lỗi nghiệp vụ trả **HTTP 420**, không phải 400/422; `classifyHttpError(420)` giờ trả `bad_request`.
- `GET /tax/detail` trả 404 trên cửa hàng này.
- Đề xuất chạy lại sau khi (a) bật `AllowOrderWhenOutStock` hoặc nhập tồn cho một sản phẩm có giá > 0, (b) script gửi `branchId` khi tạo khách (đã làm trong script). Xem "Việc cần làm tiếp".

## 12 câu hỏi của §8

### 1. Định dạng lỗi
Bằng chứng: `customer-create.json`, `customer-create-org.json`, `order-error-no-branch.json`, `order-error-bad-product.json`, `order-create-min.json`, `bad-token.json`, `token-error.json`.
- Lỗi nghiệp vụ: **HTTP 420**, body `{ "responseStatus": { "errorCode": string, "message": string, "errors": [] } }`. `errorCode` đã thấy: `KvValidateException` (thiếu chi nhánh khi tạo khách), `KvValidateBranchException` (đơn thiếu `branchId`), `KvValidateOrderException` (sai `productId` và quá số lượng cho phép). `message` là tiếng Việt, đọc được.
- Sai `productId`: 420 `KvValidateOrderException`, message nêu id hàng hoá không hợp lệ.
- Hết tồn / không cho đặt khi hết hàng: 420 `KvValidateOrderException`, message gồm tên sản phẩm và "Đặt hàng quá số lượng cho phép".
- Token sai (gọi API): **401**, body là chuỗi thuần (`raw` = chuỗi "Unauthorized"), có header `www-authenticate`.
- Lấy token với secret sai: **400**, body `{ "error": "invalid_client" }` (không có `error_description`).
- 404 (`taxes.json`): body là số `404` (JSON không phải object), nên `extractMessage` trả `null` và message là `HTTP 404`.
- Chưa bật đặt hàng: chưa xác minh (không có cách gây ra trên cửa hàng này); giả định cũng là 420 `responseStatus`.
- Vượt hạn mức: chưa xác minh (không bị chạm). Response 200 có các header `ratelimit`, `remaining`, `reset`, `hits` (chỉ ghi tên header, chưa có giá trị). Không thấy `retry-after` trên 200; giả định 429 mang `Retry-After` như Task 2.

### 2. Trường tối thiểu của `POST /orders`, `customer: { id }` hay `{ code }`
Bằng chứng: `order-error-no-branch.json` (thiếu `branchId` bị từ chối), `order-error-bad-product.json`. Không có đơn nào thành công: `order-create-min.json`, `order-create-customer-code.json` (placeholder `skipped`).
- Chắc chắn: `branchId` bắt buộc (thiếu thì 420 `KvValidateBranchException`).
- Chưa xác minh: `customer: { id }` so với `{ code }`; đơn không có `customer` có được không. Giả định của code: gửi `customer: { id }` khi có id, và cho phép đơn không có khách.
- Chưa xác minh: `purchaseDate` có bắt buộc không (script không gửi; lỗi dừng trước khi biết).

### 3. `discount`, `discountRatio`, thuế, `total`
Bằng chứng: `order-create-discount.json` (bị từ chối vì tồn), `order-create-tax.json` (`skipped`, không có taxId vì `taxes.json` là 404). **Chưa xác minh.** Giả định: `discount` ở dòng là tổng tiền giảm của cả dòng (theo tài liệu, trường `decimal?` cùng với `discountRatio` theo %); code mới gửi `discount` đơn/dòng khi người dùng đưa vào và luôn đọc lại `total` từ response. Không gửi `OrderDetailTaxs`.
Ghi chú từ hoá đơn có sẵn (`invoices-page.json`): dòng hoá đơn có `price`, `quantity`, `discount`, `subTotal`, `invoiceDetailTaxs` (mảng, rỗng). Trong mẫu, `subTotal = price × quantity` khi `discount = 0`.

### 4. Mã trạng thái đơn
Bằng chứng: `orders-page.json` (`total: 0`), không có `order-N-detail`. **Chưa xác minh** cho đơn. Theo tài liệu: trường `status` (int) và `statusValue` (chuỗi), không liệt kê bảng mã. Xem bảng giả định ở "Ảnh hưởng tới code".

### 5. Hoá đơn (chỉ đọc)
Bằng chứng: `invoices-page.json` (5 hoá đơn, tổng 46), không có `invoices-by-order.json`, không có `order-N-invoices.json`.
- Hình dạng: `{ total, pageSize, data: [...], timestamp }`. Mỗi hoá đơn: `id, code, purchaseDate, branchId, branchName, soldById, soldByName, customerId, customerCode, customerName, orderCode, total, totalPayment, status, statusValue, usingCod, createdDate, invoiceDetails[]`.
- Cả 5 hoá đơn có `status: 1`, `statusValue` là "Hoàn thành". Các mã khác chưa thấy.
- Không có hoá đơn nào gắn đơn đặt hàng: `orderCode` là chuỗi rỗng và **không có trường `orderId`** trong response (dù tài liệu có tham số lọc `orderId`). Chưa biết `GET /invoices?orderId=` cho đơn chưa có hoá đơn trả gì.
- Không có `modifiedDate` trong các hoá đơn mẫu.

### 6. Múi giờ
Bằng chứng: `branches.json`, `customers-page.json`, `invoices-page.json`, các fixture khác có trường `timestamp`.
- Mọi giá trị thời gian là chuỗi không hậu tố múi giờ, 7 chữ số phần thập phân (`2026-12-15T08:32:13.9900000`). Riêng `timestamp` của response có hậu tố `+07:00` và là 10:32 lúc chạy.
- Các bản ghi tạo sẵn (`createdDate` 08:30 đến 08:32 cùng ngày) sớm hơn `timestamp` khoảng 2 giờ. Nếu chuỗi không hậu tố là UTC thì 08:32 UTC = 15:32 giờ Việt Nam, tức nằm trong tương lai so với 10:32: không thể. Vậy chuỗi không phải UTC; phù hợp UTC+7 (và mọi offset từ +5 trở lên).
- Lưu ý: hoá đơn mẫu có `purchaseDate` sớm hơn `createdDate` của khách tạo cùng đợt đúng 1 giờ (dữ liệu giả lập của cửa hàng thử); không kết luận từ đó.
- `lastModifiedFrom` gửi dạng `YYYY-MM-DDTHH:mm:ss` giờ UTC+7 được chấp nhận (200). Chưa kiểm chứng được là nó lọc đúng múi giờ vì không có bản ghi đổi gần đây. Giữ UTC+7.
- Bất thường của script: `_query.lastModifiedFrom` trong `products-modified.json` và `orders-since.json` hiện là `{}` (Date bị JSON hoá). Không ảnh hưởng dữ liệu, chỉ ảnh hưởng ghi chú; nên sửa script khi chạy lại (ghi chuỗi đã định dạng).

### 7. `lastModifiedFrom` + `includeRemoveIds` của `/products`
Bằng chứng: `products-modified.json`.
- Có khoá `removedIds` (mảng, rỗng) trong response, ngang hàng với `total`, `pageSize`, `data`. Tài liệu viết `removeId`; thực tế là **`removedIds`**. (Normalizer vẫn nên chấp nhận cả ba cách viết.)
- Rỗng vì chưa xoá sản phẩm nào: chưa xác minh id bị xoá trả về trong khoảng thời gian nào, đặt hàng/đổi tồn có đổi `modifiedDate` không, mã có được dùng lại không.
- Sản phẩm chưa từng sửa **không có `modifiedDate`** (xem `products-page.json`, `products-recent.json`: chỉ có `createdDate`). Với bản ghi thiếu `modifiedDate`, dùng `createdDate` làm mốc.
- Với `lastModifiedFrom` 7 ngày trước, `total` là 30 (bằng tổng số sản phẩm): sản phẩm chưa sửa vẫn được trả về. Có thể bộ lọc dùng `createdDate` khi thiếu `modifiedDate`, nhưng chưa phân biệt được với việc bỏ qua bộ lọc: chưa xác minh.
- `orderBy=modifiedDate&orderDirection=Desc` (`products-recent.json`): không lỗi (200), thứ tự khác với trang mặc định, nhưng vì không sản phẩm nào có `modifiedDate` nên chưa chứng minh được sắp xếp đúng. Chưa xác minh.
- `pageSize=100` (`products-pagesize-100.json`): 200, `count` 30, `total` 30, 99 ms.

### 8. Đơn vị tính và biến thể
Bằng chứng: `product-detail.json`, `products-page.json`. Trong các sản phẩm đã lấy mẫu (3 mục ở `products-page`/`products-modified`/`products-recent` và `product-detail`) không có `masterUnitId` hay `masterProductId`; với toàn bộ 30 sản phẩm: chưa xác minh bằng fixture (script chỉ dùng dữ liệu trong bộ nhớ để chọn sản phẩm đầu). Mọi mẫu: `hasVariants: false`, `conversionValue: 1`, `type: 2`. **Chưa xác minh** đơn vị/biến thể có phải bản ghi riêng không. Giả định (theo tài liệu): mỗi đơn vị và mỗi biến thể là một bản ghi sản phẩm riêng, nối bằng `masterUnitId`/`masterProductId` (nullable, có thể vắng).
Chi tiết: `GET /products/{id}` trả **đối tượng trực tiếp** (có `inventories[]` luôn kèm), không bọc `data`. `includeInventory=true` ở list thêm `inventories[]` cho từng sản phẩm.

### 9. `DELETE /orders/{id}` và đơn đã huỷ
Bằng chứng: không có (`order-N-delete`, `order-delete-again`, `order-after-delete` không tạo ra vì không có đơn). **Chưa xác minh.** Giả định: DELETE đơn đã huỷ trả lỗi 420 hoặc 404, `GET /orders/{id}` sau khi huỷ trả đơn với trạng thái "Đã huỷ" (không phải 404); code xử lý cả hai (xem dưới). Danh sách `GET /orders` có thể vẫn trả đơn đã huỷ: giả định có.

### 10. `PUT /customers/{id}` và trường HĐĐT
Bằng chứng: `customer-update-einvoice.json` là `skipped` (tạo khách thất bại). **Chưa xác minh.** Tài liệu 2.6.4 không liệt kê trường HĐĐT trong body PUT (chỉ `taxCode`). Giả định: PUT có thể bỏ qua trường HĐĐT; code vẫn gửi và đọc lại để xác nhận, và `ensureCustomer` coi thiếu trường sau khi ghi là cảnh báo.

### 11. `GET /customers?contactNumber=`
Bằng chứng: `customers-by-phone-full.json`, `-partial.json`, `-84.json`: cả ba trả 200 và `data: []` (`total: 0`). Vì khách thử không tạo được nên không có khách khớp; **chưa xác minh** khớp chính xác hay một phần, và `84…`. Việc truy vấn không lỗi với cả ba dạng. Ghi chú: các khách có sẵn (`customers-page.json`) **không có `contactNumber`** nên không thử bằng dữ liệu có sẵn được. Giả định: khớp chính xác; code gửi `0xxxxxxxxx` và vẫn lọc lại phía client theo số chuẩn hoá.

### 12. Độ dài và việc sửa `description`
Bằng chứng: `order-create-longdesc.json` (bị từ chối vì tồn, không phải vì độ dài; thông báo không nhắc tới độ dài). **Chưa xác minh** giới hạn và việc sửa. Giả định: an toàn tới 300 ký tự (không có lỗi riêng về độ dài); code giữ `[HL:<ref>] <ghi chú>` dưới 255 ký tự cho an toàn và đọc lại `description` để đối chiếu.

## Ảnh hưởng tới code

### Định dạng lỗi và `extractMessage`
- Đọc `responseStatus.message` (đã có trong `extractMessage`), `error` (OAuth, `invalid_client`), `Message`, `message`. Cần thêm: body không phải object (chuỗi `"Unauthorized"`, số `404`) thì dùng `HTTP <status>` (đang làm đúng).
- **Đã làm:** `classifyHttpError(420)` trả `bad_request` (quyết định: 420 là từ chối nghiệp vụ/thiết lập cửa hàng; `validation` dành cho kiểm tra đầu vào trước khi gọi API). `responseStatus.errorCode` nằm trong `raw`.
- 401 trả chuỗi thuần; 400 ở endpoint token là `kind: 'auth'` (đã đúng).

### Múi giờ
Không cần đổi `parseKvTime`/`formatKvTime`: giữ UTC+7 cho chuỗi không hậu tố, 7 chữ số thập phân vẫn đọc được. Bản ghi thiếu `modifiedDate`: dùng `createdDate`.

### Bảng trạng thái đơn → `OrderStage` (giả định, chưa xác minh)
Cửa hàng thử không có đơn nào, nên chuẩn hoá theo `statusValue` (chữ) trước, rồi mã số; mã lạ thành `unknown`.
| `status` (giả định theo tài liệu KiotViet) | `statusValue` | `OrderStage` |
|---|---|---|
| 1 | Phiếu tạm | `pending` |
| 2 | Đã xác nhận | `confirmed` |
| 3 | Đang giao hàng | `delivering` |
| 4 | Hoàn thành | `completed` |
| 5 | Đã huỷ | `cancelled` |
| khác | khác | `unknown` |
Phải kiểm chứng lại bằng một đơn thật trên cửa hàng thử sau lần chạy lại.

### Bảng trạng thái hoá đơn → `InvoiceStage`
Đã thấy: `status: 1` + `statusValue` "Hoàn thành" (`invoices-page.json`, cả 5 mẫu) → `completed`. Giả định: 2 (Đã huỷ) → `cancelled`, 3 (Đang xử lý) → `processing`, 5 (Không giao được) → `failed`; mã khác → `unknown`.

### `customer: { id }` hay `{ code }`
Chưa xác minh; code gửi `{ id }` khi có id.

### Nghĩa `discount` ở dòng
Chưa xác minh (xem câu 3). Giả định: tổng tiền giảm của cả dòng; đọc lại `total` từ response, không tự tính.

### `OrderDetailTaxs`
Chưa xác minh; **không gửi**. `GET /tax/detail` trả 404 trên cửa hàng này nên cũng không có `taxId` để thử.

### Trường COD
Hoá đơn có `usingCod` (boolean, xem `invoices-page.json`); đơn đặt hàng chưa thấy, tài liệu có `usingCod` ở đơn. Không có trường số tiền COD riêng. **Bỏ `delivery.codAmount` khỏi `CreateOrderInput`** theo quy tắc của brief (không có trường COD tiền rõ ràng); vẫn đọc `usingCod`.

### `PUT /customers` và HĐĐT
Chưa xác minh (xem câu 10).

### `contactNumber`: chính xác hay một phần
Chưa xác minh (xem câu 11). Code lọc lại phía client.

### Độ dài `description`
Chưa xác minh (xem câu 12).

### `orderBy=modifiedDate`
Được chấp nhận (200) nhưng chưa chứng minh sắp xếp đúng. Code không phụ thuộc vào thứ tự.

### `removeId`
Khoá thực tế là `removedIds` (mảng). Chuẩn hoá `removeId`/`removeIds`/`removedIds` như đã định.

### Đơn đã xoá
Chưa xác minh. Code coi cả 404 lẫn trạng thái huỷ là "đã huỷ"; DELETE lần hai không được coi là lỗi nghiêm trọng.

### Bao bì response
- **List**: `{ total, pageSize, data: [...], timestamp }`. `/products` với `includeRemoveIds` thêm `removedIds`. Không có `currentItem` trong response. `/settings` trả đối tượng phẳng, không có `data`.
- **Detail** (`GET /products/{id}`): đối tượng trực tiếp, không bọc.
- **Create** (`POST /orders`, `POST /customers`): chưa thấy thành công; code đọc `id` ở gốc hoặc trong `data` (đang làm đúng trong script).
- Tên trường đa dạng chữ hoa/thường: `settings` dùng PascalCase (`AllowOrderWhenOutStock`...), phần còn lại camelCase.
- Bản ghi đã sửa có `modifiedDate`; chưa sửa thì chỉ có `createdDate`.

### Token
- Lỗi token (`token-error.json`): 400, `{ "error": "invalid_client" }`, `kind: 'auth'`.
- Token sai khi gọi API (`bad-token.json`): 401, thân là chuỗi, có header `www-authenticate`, `kind: 'auth'`.

## Việc cần làm tiếp
1. Chạy lại phần ghi sau khi bật `AllowOrderWhenOutStock` hoặc nhập tồn cho một sản phẩm có `basePrice` > 0 ở chi nhánh đầu. Script đã được sửa: gửi `branchId` dạng mảng rồi gửi lại dạng số nếu vẫn 420 về chi nhánh, chọn sản phẩm có tồn và giá (ghi `product-pick.json`), ghi `lastModifiedFrom` trong `_query` dạng chuỗi.
2. Đọc `taxes-alt-taxes.json` và `taxes-alt-tax.json` (script đã thử `/taxes` và `/tax`) để chọn đường dẫn thuế đúng.
3. Sau khi chạy lại, cập nhật các mục "chưa xác minh" và hai bảng trạng thái.

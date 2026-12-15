# KiotViet Public API: overview, authentication, pagination, rate limit

> Source: https://www.kiotviet.vn/huong-dan-su-dung-kiotviet/retail-ket-noi-api/public-api/ (page note: "Tài liệu được cập nhật mới nhất ngày 20/10/2026"). Field tables copied verbatim; sample client_id/client_secret values omitted.

> Pagination and rate limit are documented per endpoint on the page; the general note below states the GET limit (5000 requests/hour). Package default is more conservative (3000/h).

1. Giới thiệu
KiotViet Public API được phát triển để hỗ trợ việc tích hợp và trao đổi dữ liệu giữa KiotViet và các nền tảng website, thương mại điện tử, CRM…
 KiotViet Public API cung cấp cơ chế đọc và ghi các đối tượng sau:

- Nhóm hàng: lấy danh sách nhóm hàng hóa với các thông tin về tên nhóm hàng và quan hệ giữa các nhóm hàng (2.3)

- Hàng hóa: lấy thông tin sản phẩm, tạo mới, sửa, xóa sản phẩm, thuộc tính của sản phẩm (2.4)

- Đặt hàng: lấy thông tin đơn hàng, tạo đơn hàng, cập nhật và hủy đơn hàng (2.5)

- Hóa đơn: lấy thông tin hóa đơn, tạo hóa đơn, cập nhật và hủy hóa đơn (2.12)

- Khách hàng: lấy danh sách khách hàng và thao tác trên thông tin khách hàng (2.6)

- Phiếu nhập hàng: thông tin phiếu nhập (2.15)

- Các API phụ trợ:

Danh sách chi nhánh

Danh sách người dùng (2.8)

Danh sách tài khoản ngân hàng (2.9)

Danh sách thu khác (2.10)

Webhook (2.11)

Nhóm khách hàng (2.13)

Sổ quỹ (2.14)

Lưu ý : Các Params có ? ở trong giá trị là những trường có thể không truyền

2. Chức năng
Mục này mô tả thông tin chi tiết của từng API. Các thông tin bao gồm:

- Tên API

- Mục đích sử dụng của API

- Cấu trúc của API

- Chi tiết tham số trong request

- Nội dung response trả về

Lưu ý:

- Ngoại trừ API lấy thông tin Authentication Code và Access Token, toàn bộ các API khác đều có header trong request với thông tin:

“Retailer”: tên gianhàng

“Authorization”: Bearer {Mã Access Token}

Ví dụ:

Retailer: taphoaxyz

Authorization: Bearer <token>

- Với các hàm GET sẽ giới hạn 5000 request/1h.

## 2.1. Authenticate
Kiotviet API xác thực dựa trên cơ chế xác thực OAuth 2.0, để kết nối được hệ thống cần có 2 thông tin: ClientId và Mã bảo mật. Thông tin này được truy cập vào “Thiết lập cửa hàng” bằng tài khoản admin => Chọn Thiết lập kết nối API

Trong trường hợp không thể lấy được thông tin trên vui lòng liên hệ với bộ phận CSKH để được hỗ trợ.

- Sau khi có được thông tin ClientId và Mã bảo mật (client_secret). Có thể sử dụng các thư viện theo từng ngôn ngữ để lấy thông tin Access Token, ví dụ:

Với C#: https://www.nuget.org/packages/OAuth2Client/

Với PHP: https://github.com/thephpleague/oauth2-client

- Thông tin endpoint authenticate như sau:

Authorization Endpoint: http://id.kiotviet.vn/connect/authorize

Token Endpoint: http://id.kiotviet.vn/connect/token

- Hoặc có thể call API bên dưới (2.2)

## 2.2. Lấy thông tin Access Token
- Mục đích sử dụng: API lấy thông tin Access Token để truy cập

- Phương thức và URL: POST https://id.kiotviet.vn/connect/token

- Request:

scopes: PublicApi.Access //Phạm vi truy cập (Public API)

grant_type: client_credentials //Thông tin truy cập dạng token

client_id: <omitted> //Client Id

client_secret: <omitted> //Client secret

- Header

"Content-Type":"application/x-www-form-urlencoded"

scope

- Body

| scopes=PublicApi.Access&grant_type=client_credentials&client_id=<omitted>&client_secret=<omitted> |
|---|

- Response:

| { "access_token": "", "expires_in": 86400, "token_type": "Bearer"} |
|---|

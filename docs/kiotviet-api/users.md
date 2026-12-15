# Users (2.8)

> Source: https://www.kiotviet.vn/huong-dan-su-dung-kiotviet/retail-ket-noi-api/public-api/ (page note: "Tài liệu được cập nhật mới nhất ngày 20/10/2026"). Field tables copied verbatim; sample client_id/client_secret values omitted.

## 2.8. Lấy danh sách người dùng
- Mục đích sử dụng: Trả lại danh sách toàn bộ người dùng của cửa hàng đã được xác nhận và không cho thấy thông tin Super Admin (isAdmin = true).

- Phương thức và URL: GET https://public.kiotapi.com/users

- Request: Sử dụng hàm GET với tham số:

“lastModifiedFrom”: datetime? // thời gian cập nhật
 “pageSize”: int?, // số items trong 1 trang, mặc định 20 items, tối đa 100 items
 “currentItem”: int?,
 “orderBy”: string, //Sắp xếp dữ liệu theo trường orderBy (Ví dụ: orderBy=name)
 “orderDirection”: string, //Sắp xếp kết quả trả về theo: Tăng dần Asc (Mặc định), giảm dần Desc, “includeRemoveIds”: boolean //Có lấy thông tin danh sách Id bị xoá dựa trên lastModifiedFrom

- Response:

| {“total”: int, “pageSize”: int, “data”: [{“id”: long, // ID người dùng "userName": string, // Tên đăng nhập "givenName": string, // Họ tên “address”: string, // Địa chỉ “mobilePhone”: string // Điện thoại “email”: string, // Email “description”: string, // ghi chú “retailerId”: int, // Id cửa hàng “birthDate”: date // Ngày sinh “createdDate”: datetime}],“removeIds”: int [] // danh sách khách hàng bị xóa và ngừng hoạt động dựa trên ModifiedDate} |
|---|

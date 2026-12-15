# Branches (2.7)

> Source: https://www.kiotviet.vn/huong-dan-su-dung-kiotviet/retail-ket-noi-api/public-api/ (page note: "Tài liệu được cập nhật mới nhất ngày 20/10/2026"). Field tables copied verbatim; sample client_id/client_secret values omitted.

## 2.7. Lấy danh sách chi nhánh
- Mục đích sử dụng: Trả lại danh sách toàn bộ chi nhánh của cửa hàng đã được xác nhận

- Phương thức và URL: GET https://public.kiotapi.com/branches

- Request: Sử dụng hàm GET với tham số:

“lastModifiedFrom”: datetime? // thời gian cập nhật
 “pageSize”: int?, // số items trong 1 trang, mặc định 20 items, tối đa 100 items
 “currentItem”: int?,
 “orderBy”: string, //Sắp xếp dữ liệu theo trường orderBy (Ví dụ: orderBy=name)
 “orderDirection”: string, //Sắp xếp kết quả trả về theo: Tăng dần Asc (Mặc định), giảm dần Desc, “includeRemoveIds”: boolean, //Có lấy thông tin danh sách Id bị xoá dựa trên lastModifiedFrom

- Response:

| {"removedIds": int [], // chi nhánh ngừng hoạt động "total": int, “pageSize”: int, "data": [{"id": int, // Id chi nhánh "branchName": string, “branchCode”: string, "contactNumber": string, "retailerId": int, // Id cửa hàng "email": string, “address”: string, "modifiedDate": datetime? “createdDate”: datetime}"timestamp": datetime} |
|---|

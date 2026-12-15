# Taxes (2.27)

> Source: https://www.kiotviet.vn/huong-dan-su-dung-kiotviet/retail-ket-noi-api/public-api/ (page note: "Tài liệu được cập nhật mới nhất ngày 20/10/2026"). Field tables copied verbatim; sample client_id/client_secret values omitted.

## 2.27. Thuế

## 2.27.1. Lấy danh sách Thuế đang được hỗ trợ bởi Kiotviet
- Mục đích sử dụng: Trả thông tin Thuế đang được hỗ trợ bởi Kiotviet

- Phương thức: GET

- URL: https://public.kiotapi.com/tax/detail

- Request: Sử dụng hàm GET, không có tham số

- Response:

| { "data": [ { "taxId": 1, // ID của loại thuế "taxName": "VAT 0%", // Tên loại thuế "value": 0, // Giá trị % thuế, null nếu không xác định "type": "Khấu trừ" // Phương pháp tính thuế ("Khấu trừ" \| "Trực tiếp") }, { "taxId": 2, "taxName": "KCT", "value": null, "type": "Khấu trừ" } ], "message": "string", // Nội dung thông báo "isSuccess": true // Thành công không} |
|---|

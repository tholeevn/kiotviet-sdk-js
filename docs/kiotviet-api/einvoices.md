# E-invoices (2.28)

> Source: https://www.kiotviet.vn/huong-dan-su-dung-kiotviet/retail-ket-noi-api/public-api/ (page note: "Tài liệu được cập nhật mới nhất ngày 20/10/2026"). Field tables copied verbatim; sample client_id/client_secret values omitted.

> WRITE-BACK ONLY: this endpoint records e-invoice issuance info for invoices not issued by KiotViet. This package must NOT call it (writes to /einvoices are blocked); kept for reference only.

## 2.28. Hóa đơn điện tử

## 2.28.1. Cập nhật thông tin phát hành Hóa đơn điện tử với hóa đơn không phát hành từ Kiotviet
- Mục đích sử dụng: Cập nhật thông tin phát hành Hóa đơn điện tử (HĐĐT) cho nhiều hóa đơn cùng lúc

- Phương thức: PUT

- URL: https://public.kiotapi.com/einvoices/info

- Lưu ý:

Hóa đơn đã được phát hành HĐĐT từ hệ thống KiotViet sẽ không thể cập nhật qua API này.

Hóa đơn đã được cập nhật HĐĐT qua API này có thể được cập nhật lại với toàn bộ thông tin.

- Request: Sử dụng hàm GET, không có tham số

| { "data": [ { "invoiceId": 1234567, "invoiceRefId": "3fa85f64-5717-4562-b3fc-2c963f66afa6", "partnerTransactionCode": "FPT-TXN-00123", "partner": 3, "status": 2, "invoiceNumber": "00000010", "type": 1, "publishDate": "2026-05-07T10:30:00", "serial": "C24TAA" } ]} |
|---|

| Field | Data type | Bắt buộc? | Description |
|---|---|---|---|
| invoiceId | long | x | Mã hóa đơn cần cập nhật thông tin HĐĐT |
| invoiceRefId | string | x | UUID của hóa đơn điện tử |
| partnerTransactionCode | string |  | Mã tra cứu hóa đơn tại nhà cung cấp |
| partner | int | x | MISA = 0, VNPT = 1, VIETTEL = 2, FPT = 3, KIOTVIET = 4, |
| status | int | x | Trạng thái của việc đẩy hóa đơn. Bao gồm:0 \| Unpublish \| Chưa phát hành 1 \| Processing \| Đang xử lý 2 \| PublishSuccess \| Đã phát hành 3 \| PublishError \| Phát hành lỗi 4 \| Transferred \| Đã chuyển 5 \| Submitted \| Đã gửi CQT 6 \| Approved \| CQT chấp nhận 7 \| Rejected \| CQT kiểm tra không hợp lệ |
| invoiceNumber | string |  | Số hóa đơn điện tử |
| type | int | x | Loại phát hành mẫu hóa đơn 0 = NORMAL (Phát hành hóa đơn thông thường) 1 = POS (Phát hành hóa đơn từ MTT) |
| publishDate | datetime |  | Ngày phát hành hóa đơn điện tử |
| serial | string |  | Ký hiệu hóa đơn |

- Response:

| { "message": "Cập nhật dữ liệu thành công"} |
|---|
